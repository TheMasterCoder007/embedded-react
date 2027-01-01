/*
 * Copyright 2026 Cory Lamming
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// sync-version.mts — propagate the repo-root VERSION (the single source of truth) into every artifact that
// carries a version, so the LOCKSTEP ship (engine + npm + ESP-IDF + PlatformIO) never drifts.
//
//   node tools/sync-version.mts           # write VERSION into all targets
//   node tools/sync-version.mts --check   # verify all targets already match VERSION (CI gate; non-zero on drift)
//
// The exact set of files a version bump touches is exported as versionedFiles() so tools/release.mts can
// stage precisely those — one source of truth, so the writer and the release commit can never disagree.
// To release: edit VERSION, run this, commit, tag vX.Y.Z.

import {readFileSync, writeFileSync, existsSync, readdirSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dirname, resolve} from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_FILE = resolve(ROOT, 'VERSION');
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** One file that carries the version: how to read it back and how to write it. */
interface Manifest {
  path: string;
  read: (text: string) => string | undefined;
  write: (text: string, version: string) => string;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Targets: the single source of truth for which files carry the version
 ---------------------------------------------------------------------------------------------------------------------*/

// JSON manifests — the "version" field (preserve 2-space formatting + trailing newline).
const jsonRead = (text: string) => JSON.parse(text).version;
const jsonWrite = (text: string, version: string) => {
  const manifest = JSON.parse(text);
  manifest.version = version;
  return JSON.stringify(manifest, null, 2) + '\n';
};

// npm lockfiles (lockfileVersion 3) carry the package version in TWO places — the top-level `version`
// and `packages[""].version` — and drift if only `npm install` ever touches them. Sync both. (A
// JSON.parse → re-stringify roundtrip of an npm-written lockfile is byte-identical, so the only change
// is the version lines.)
const lockRead = (text: string) => {
  const lockfile = JSON.parse(text);
  const topVersion = lockfile.version;
  const packageVersion = lockfile.packages?.['']?.version;
  if (topVersion && packageVersion && topVersion !== packageVersion)
    return `${topVersion} (lockfile versions disagree)`;
  return packageVersion || topVersion;
};
const lockWrite = (text: string, version: string) => {
  const lockfile = JSON.parse(text);
  lockfile.version = version;
  if (lockfile.packages && lockfile.packages[''])
    lockfile.packages[''].version = version;
  return JSON.stringify(lockfile, null, 2) + '\n';
};

// idf_component.yml — a `version: "x"` line (regex, no YAML dependency).
const YAML_VERSION = /^version:\s*["']?([^"'\n]+)["']?\s*$/m;
const yamlRead = (text: string) => YAML_VERSION.exec(text)?.[1]?.trim();
const yamlWrite = (text: string, version: string) =>
  text.replace(YAML_VERSION, `version: "${version}"`);

// The runtime's idf_component.yml also pins the engine component, which ships at the same version.
const YAML_ENGINE_PIN = /(embedded-react:\s*\n\s*version:\s*")(\d+\.\d+\.\d+)/;
const runtimeYamlRead = (text: string) => {
  const own = yamlRead(text);
  const engine = YAML_ENGINE_PIN.exec(text)?.[2];
  if (!own || !engine) return undefined;
  return engine === own ? own : `${own} (engine pin is ${engine})`;
};
const runtimeYamlWrite = (text: string, version: string) =>
  yamlWrite(text, version).replace(YAML_ENGINE_PIN, `$1${version}`);

// er_version.h — the C single-source-of-truth header; regenerate the macro block.
const HEADER_VERSION = /#define ER_VERSION_STRING "([^"]+)"/;
const headerRead = (text: string) => HEADER_VERSION.exec(text)?.[1];
const headerWrite = (text: string, version: string) => {
  const [, major, minor, patch] = SEMVER.exec(version)!;
  return text
    .replace(
      /#define ER_VERSION_MAJOR \d+/,
      `#define ER_VERSION_MAJOR ${major}`,
    )
    .replace(
      /#define ER_VERSION_MINOR \d+/,
      `#define ER_VERSION_MINOR ${minor}`,
    )
    .replace(
      /#define ER_VERSION_PATCH \d+/,
      `#define ER_VERSION_PATCH ${patch}`,
    )
    .replace(
      /#define ER_VERSION_STRING "[^"]*"/,
      `#define ER_VERSION_STRING "${version}"`,
    );
};

// README.md — the install snippets pin the version (so copy-paste installs match the release):
// CMake FetchContent GIT_TAG, ESP-IDF `^x`, PlatformIO `#vx`. Each regex captures the prefix (group 1)
// and the MAJOR.MINOR.PATCH (group 2). Drift here ships a README that tells users to pin the wrong tag.
// The global ones cover every copy of the line. GIT_TAG is first-match only, since a later one could be QuickJS's.
const README_PINS = [
  /(GIT_TAG\s+v)(\d+\.\d+\.\d+)/, // CMake FetchContent
  /(embedded-react\^)(\d+\.\d+\.\d+)/g, // ESP-IDF add-dependency
  /(embedded-react-runtime\^)(\d+\.\d+\.\d+)/g, // ESP-IDF add-dependency, Flow B
  /(embedded-react\.git#v)(\d+\.\d+\.\d+)/g, // PlatformIO lib_deps
];
const readmeRead = (text: string) => {
  const found = README_PINS.map(pattern =>
    pattern.global
      ? [...text.matchAll(pattern)].map(match => match[2])
      : (pattern.exec(text)?.slice(2) ?? []),
  );
  if (found.some(versions => !versions.length)) return undefined; // every pin has to be there
  const versions = found.flat();
  return versions.every(version => version === versions[0])
    ? versions[0]
    : `${versions[0]} (install pins disagree)`;
};
const readmeWrite = (text: string, version: string) =>
  README_PINS.reduce(
    (updated, pattern) => updated.replace(pattern, `$1${version}`),
    text,
  );

// Demo apps (demos/<name>/package.json) — self-contained consumer projects, and the source the
// `create-embedded-react --template <name>` starters ship. Each pins `embedded-react` in dependencies;
// keep it in lockstep so a checked-out demo installs the matching release. (The scaffolder re-pins to its
// own version at scaffold time, but the source pin must not drift, or --check fails.)
const depPinRead = (dependency: string) => (text: string) => {
  const pin = JSON.parse(text).dependencies?.[dependency];
  return pin ? pin.replace(/^[\^~]/, '') : undefined;
};
const depPinWrite = (dependency: string) => (text: string, version: string) => {
  const manifest = JSON.parse(text);
  if (manifest.dependencies?.[dependency])
    manifest.dependencies[dependency] = `^${version}`;
  return JSON.stringify(manifest, null, 2) + '\n';
};

// Example CMakeLists (ESP32 + RP2040) — the Flow A / Flow B fetch templates pin the embedded-react release they pull
// when copied OUT of the monorepo (`FetchContent ... GIT_TAG vX.Y.Z`). The pin must track the release, or a
// copied-out template re-drifts every bump and fetches the wrong tag. The regex matches only the
// `GIT_TAG <space> vX.Y.Z` form (the embedded_react declare) — NOT QuickJS's `GIT_TAG ${QUICKJS_GIT_TAG}`
// (no literal version) — so the QuickJS pin is left untouched.
const GIT_TAG_PIN = /(GIT_TAG\s+v)(\d+\.\d+\.\d+)/;
const gitTagRead = (text: string) => GIT_TAG_PIN.exec(text)?.[2];
const gitTagWrite = (text: string, version: string) =>
  text.replace(GIT_TAG_PIN, `$1${version}`);

// Docs pages that show an app's package.json pin `embedded-react` too. Every page with a pin is found
// by looking, so a new guide needs no entry here.
const DOCS_DIR = 'website/docs';
const GENERATED_DOCS = ['changelog.md', 'roadmap.md']; // copied in by website/scripts/sync-repo-docs.mts
const DOC_PIN = /("embedded-react":\s*"[\^~]?)(\d+\.\d+\.\d+)/g;
const docPinRead = (text: string) => {
  const versions = [...text.matchAll(DOC_PIN)].map(match => match[2]);
  if (!versions.length) return undefined;
  return versions.every(version => version === versions[0])
    ? versions[0]
    : `${versions[0]} (pins disagree)`;
};
const docPinWrite = (text: string, version: string) =>
  text.replace(DOC_PIN, `$1${version}`);
const docPinManifests = () =>
  readdirSync(resolve(ROOT, DOCS_DIR), {recursive: true, encoding: 'utf8'})
    .map(file => file.replaceAll('\\', '/'))
    .filter(file => /\.mdx?$/.test(file) && !GENERATED_DOCS.includes(file))
    .sort()
    .map(file => `${DOCS_DIR}/${file}`)
    .filter(
      path =>
        docPinRead(readFileSync(resolve(ROOT, path), 'utf8')) !== undefined,
    )
    .map(path => ({path, read: docPinRead, write: docPinWrite}));

// The website installs the published package, so it needs the same Node floor.
const NODE_FLOOR_SOURCE = 'packages/embedded-react/package.json';
const nodeFloor = (path: string) =>
  JSON.parse(readFileSync(resolve(ROOT, path), 'utf8')).engines?.node;
// The lockfile repeats its package's engines, under the root entry.
const NODE_FLOOR_COPIES = [
  {path: 'website/package.json', rootPackage: (manifest: any) => manifest},
  {
    path: 'website/package-lock.json',
    rootPackage: (lockfile: any) => lockfile.packages[''],
  },
];

// Version-bearing manifests — each independently published artifact, the engine's C header, the README
// install pins, and the example fetch-template tags.
const MANIFESTS: Manifest[] = [
  {
    path: 'packages/embedded-react/package.json',
    read: jsonRead,
    write: jsonWrite,
  },
  {
    path: 'packages/embedded-react/package-lock.json',
    read: lockRead,
    write: lockWrite,
  },
  {
    path: 'create-embedded-react/package.json',
    read: jsonRead,
    write: jsonWrite,
  },
  {path: 'editors/vscode/package.json', read: jsonRead, write: jsonWrite},
  {
    path: 'editors/vscode/package-lock.json',
    read: lockRead,
    write: lockWrite,
  },
  {path: 'library.json', read: jsonRead, write: jsonWrite},
  {
    path: 'demos/thermostat/package.json',
    read: depPinRead('embedded-react'),
    write: depPinWrite('embedded-react'),
  },
  {
    path: 'demos/watch-face/package.json',
    read: depPinRead('embedded-react'),
    write: depPinWrite('embedded-react'),
  },
  {path: 'engine/idf_component.yml', read: yamlRead, write: yamlWrite},
  {
    path: 'runtime/idf_component.yml',
    read: runtimeYamlRead,
    write: runtimeYamlWrite,
  },
  {path: 'engine/include/er_version.h', read: headerRead, write: headerWrite},
  {path: 'README.md', read: readmeRead, write: readmeWrite},
  // The docs site repeats the README's installation snippets, in the same three formats.
  {
    path: 'website/docs/getting-started/installation.mdx',
    read: readmeRead,
    write: readmeWrite,
  },
  // The playground runs the published package, pinned exactly so it tracks each release. The docs
  // workflow installs this pin once the release is on npm (the lockfile cannot know the new tarball's
  // hash until then, so it is updated by hand afterwards; pull requests run `npm ci` to catch it).
  {
    path: 'website/package.json',
    read: (text: string) =>
      JSON.parse(text).devDependencies?.['embedded-react'],
    write: (text: string, version: string) => {
      const manifest = JSON.parse(text);
      manifest.devDependencies['embedded-react'] = version;
      return JSON.stringify(manifest, null, 2) + '\n';
    },
  },
  {
    path: 'examples/esp32/esp32-s3a/CMakeLists.txt',
    read: gitTagRead,
    write: gitTagWrite,
  },
  {
    path: 'examples/esp32/esp32-s3b/CMakeLists.txt',
    read: gitTagRead,
    write: gitTagWrite,
  },
  {
    path: 'examples/esp32/esp32-p4/CMakeLists.txt',
    read: gitTagRead,
    write: gitTagWrite,
  },
  {
    path: 'examples/esp32/esp32-2432s028r/CMakeLists.txt',
    read: gitTagRead,
    write: gitTagWrite,
  },
  {
    path: 'examples/rp2040/rp2040-touch-lcd-1.69/CMakeLists.txt',
    read: gitTagRead,
    write: gitTagWrite,
  },
  ...docPinManifests(),
];

// LICENSE + NOTICE: each independently published artifact (the npm packages; the engine as a CMake /
// ESP-IDF / PlatformIO component) is its OWN distribution, so per Apache-2.0 §4 it must carry its own
// LICENSE and NOTICE. The repo-root copies are the source of truth; mirror them into each package dir so
// `npm pack` / `compote upload` / `pio publish` include them (and never drift — --check verifies).
const LEGAL_FILES = ['LICENSE', 'NOTICE'];
const PACKAGE_DIRS = [
  'packages/embedded-react',
  'create-embedded-react',
  'editors/vscode',
  'engine',
  'runtime',
];
const legalMirrors = () =>
  PACKAGE_DIRS.flatMap(dir =>
    LEGAL_FILES.map(legalFile => `${dir}/${legalFile}`),
  );

/**
 * @brief The complete set of repo-relative files a version bump touches: the VERSION file, every
 *        version-bearing manifest, and each package's mirrored LICENSE/NOTICE. tools/release.mts imports
 *        this so it stages exactly the files this script writes — the two can never drift apart.
 *
 * @return Array of repo-root-relative paths.
 */
export function versionedFiles(): string[] {
  return [
    ...new Set([
      'VERSION',
      ...MANIFESTS.map(manifest => manifest.path),
      ...legalMirrors(),
    ]),
  ];
}

/**
 * @brief Lists what this file expects and can't find: a root source file, manifest or package folder that
 *        isn't on disk, or a manifest whose version or install pin isn't in the form its reader looks for.
 *        The LICENSE and NOTICE copies aren't listed, since a sync recreates them.
 *
 * @return Array of descriptions, each starting with a repo-root-relative path; empty when everything is there.
 */
export function missingTargets(): string[] {
  const missing = ['VERSION', ...LEGAL_FILES, ...PACKAGE_DIRS].filter(
    path => !existsSync(resolve(ROOT, path)),
  );
  for (const manifest of MANIFESTS) {
    const path = resolve(ROOT, manifest.path);
    if (!existsSync(path)) missing.push(manifest.path);
    else if (manifest.read(readFileSync(path, 'utf8')) === undefined)
      missing.push(`${manifest.path} (its version or an install pin)`);
  }
  return missing;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Main: run only when invoked directly (a no-op side-effect-free import otherwise)
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Syncs (or, with --check, verifies) every versioned artifact against the repo-root VERSION.
 *
 * @return Does not return; exits the process with a status code (0 ok, 1 drift or a missing target, 2 bad args).
 */
function main() {
  // Modes:
  //   (default)        write VERSION → every artifact.
  //   --set X.Y.Z      first write X.Y.Z into VERSION, then sync (used by the release helper).
  //   --check          verify every artifact matches the VERSION file.
  //   --check X.Y.Z    verify every artifact AND the VERSION file match X.Y.Z (the release tag gate).
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const setIndex = args.indexOf('--set');
  const setVersion = setIndex >= 0 ? args[setIndex + 1] : null;
  const versionArg = args.find(
    (arg, argIndex) => SEMVER.test(arg) && argIndex !== setIndex + 1,
  ); // bare X.Y.Z (not the --set value)

  if (setVersion && !SEMVER.test(setVersion)) {
    console.error(
      `--set needs a MAJOR.MINOR.PATCH version (got "${setVersion ?? ''}")`,
    );
    process.exit(2);
  }
  // Checked before anything is written, so a failed --set leaves the tree as it was.
  const missing = missingTargets();
  if (missing.length) {
    console.error('Listed in tools/sync-version.mts but not found:');
    for (const path of missing) console.error(`  ${path}`);
    console.error('If one moved or was reworded, update that file to match.');
    process.exit(1);
  }

  // In --set mode, the new version IS the source of truth — write it into VERSION up front.
  if (setVersion && !check) writeFileSync(VERSION_FILE, setVersion + '\n');

  // The version everything is expected to be: --check <tag> uses the tag; otherwise the VERSION file.
  const version =
    check && versionArg
      ? versionArg
      : readFileSync(VERSION_FILE, 'utf8').trim();
  if (!SEMVER.test(version)) {
    console.error(`VERSION must be "MAJOR.MINOR.PATCH" (got "${version}")`);
    process.exit(2);
  }

  const drift: {file: string; found: string | undefined}[] = []; // { file, found } when --check finds a mismatch
  const wrote: string[] = [];

  // In `--check <tag>` mode the VERSION file itself must equal the tag (catches the "forgot to bump" case).
  if (check && versionArg) {
    const fileVersion = readFileSync(VERSION_FILE, 'utf8').trim();
    if (fileVersion !== versionArg)
      drift.push({file: 'VERSION', found: fileVersion});
  }

  // Version-bearing manifests.
  for (const manifest of MANIFESTS) {
    const path = resolve(ROOT, manifest.path);
    const text = readFileSync(path, 'utf8');
    if (check) {
      const found = manifest.read(text);
      if (found !== version) drift.push({file: manifest.path, found});
      continue;
    }
    const next = manifest.write(text, version);
    if (next !== text) {
      writeFileSync(path, next);
      wrote.push(manifest.path);
    }
  }

  // The website's Node floor.
  const wantFloor = nodeFloor(NODE_FLOOR_SOURCE);
  for (const copy of NODE_FLOOR_COPIES) {
    const path = resolve(ROOT, copy.path);
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    const rootPackage = copy.rootPackage(manifest);
    const haveFloor = rootPackage.engines?.node;
    if (haveFloor === wantFloor) continue;
    if (check) {
      drift.push({
        file: copy.path,
        found: `engines.node is ${haveFloor ?? '(missing)'}, ${NODE_FLOOR_SOURCE} has ${wantFloor}`,
      });
    } else {
      rootPackage.engines = {...rootPackage.engines, node: wantFloor};
      writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
      wrote.push(`${copy.path} (engines.node)`);
    }
  }

  // Per-package LICENSE + NOTICE mirrors.
  for (const dir of PACKAGE_DIRS) {
    for (const legalFile of LEGAL_FILES) {
      const want = readFileSync(resolve(ROOT, legalFile), 'utf8');
      const destination = resolve(ROOT, dir, legalFile);
      const have = existsSync(destination)
        ? readFileSync(destination, 'utf8')
        : null;
      if (check) {
        if (have !== want)
          drift.push({
            file: `${dir}/${legalFile}`,
            found: have == null ? '(missing)' : 'differs from root',
          });
      } else if (have !== want) {
        writeFileSync(destination, want);
        wrote.push(`${dir}/${legalFile}`);
      }
    }
  }

  if (check) {
    if (drift.length) {
      console.error(
        `Drift from the repo-root source of truth (VERSION=${version}, LICENSE, NOTICE, Node floor):`,
      );
      for (const entry of drift)
        console.error(`  ${entry.file}: ${entry.found}`);
      console.error('Run `node tools/sync-version.mts` and commit.');
      process.exit(1);
    }
    console.log(`✓ all artifacts at ${version}; LICENSE + NOTICE in sync`);
  } else {
    console.log(
      `Synced to ${version}${wrote.length ? ' → ' + wrote.join(', ') : ' (all already current)'}`,
    );
  }
}

// Run only when executed directly (`node tools/sync-version.mts ...`), not when imported (release.mts).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main();
