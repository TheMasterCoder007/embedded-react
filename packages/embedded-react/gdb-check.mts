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

// gdb-check — checks the GDB a debug session is about to run, before it runs.
//
// The debug adapter needs GDB 14 or later, built with Python. A toolchain's GDB is often older, has no Python, or
// is linked against a Python that isn't installed. Each of those gets its own message, with what to do about it.
//
// Espressif's GDB is a launcher beside one build per Python version. It asks the first Python on PATH for its
// version and runs the build for it, or the build with no Python when it has none. For that GDB the check finds a
// Python it has a build for, and returns an environment with it first on PATH.
//
// A Windows GDB linked against a Python DLL, as the Arm GNU Toolchain's `arm-none-eabi-gdb-py` is, finds it only
// beside itself or on PATH, where Python's installer doesn't put it. For that GDB the check finds the Python's
// folder in the registry, and returns an environment with it first on PATH.
//
// GDB's own debug adapter runs on a thread. A GDB built without threading, as Espressif's for Windows is, can't
// start it, so the check says the session is to run it with GDB/MI.

import {execFile} from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join, posix, win32} from 'node:path';

/** How a program ran. */
export interface Ran {
  /** Why it could not start, as Node names it (`ENOENT`), or null. */
  failure: string | null;
  status: number | null;
  /** What it printed, stdout then stderr. */
  output: string;
}

/** The machine the check runs on. Tests pass a stand-in. */
export interface Host {
  platform: NodeJS.Platform;
  home: string;
  run(
    command: string,
    args: string[],
    cwd: string | undefined,
    environment: NodeJS.ProcessEnv,
  ): Promise<Ran>;
  /** The names in a folder, or none when it can't be read. */
  list(folder: string): string[];
  /** A path with its links followed. */
  real(path: string): string;
  /** A file's bytes as text, or none when it can't be read. */
  read(path: string): string;
  /** A Windows registry key's default value, or null when it has none. */
  registry(key: string): Promise<string | null>;
  /** Makes a folder that holds one link, and returns the folder. */
  link(name: string, target: string): string;
  remove(folder: string): void;
}

/** What a session runs GDB with: its own debug adapter, or GDB/MI for one that can't start it. */
export type Interpreter = 'dap' | 'mi';

/** A GDB that passed. */
export interface CheckedGdb {
  /** The environment to run it in. */
  environment: NodeJS.ProcessEnv;
  interpreter: Interpreter;
  /** Something to tell the developer, or null. */
  note: string | null;
  /** Removes what the check made. */
  cleanUp(): void;
}

type Version = [major: number, minor: number];

const GDB_MAJOR = 14;
const RUN_TIMEOUT_MS = 15000;
const OUTPUT_KEPT = 600;
const LINES_KEPT = 3;
const PYTHON_MARK = 'erb-python ';
const PYTHON_VERSION = "import sys; print('%d.%d' % sys.version_info[:2])";
const PROBE = [
  '-nx',
  '-batch',
  '-ex',
  'show version',
  '-ex',
  `python import sys; print('${PYTHON_MARK}%d.%d' % sys.version_info[:2])`,
];
/** Starts GDB's own debug adapter and ends. */
const DAP_PROBE = ['-nx', '-batch', '-i', 'dap'];
const NO_THREADING = /compiled without threading/;
/** Windows's exit status for a program whose DLL is missing. */
const DLL_NOT_FOUND = 0xc0000135;
const GUIDE = 'https://embedded-react.dev/guides/debugging#a-gdb-for-the-board';

const hostMachine: Host = {
  platform: process.platform,
  home: homedir(),
  run: (command, args, cwd, environment) =>
    new Promise(done => {
      execFile(
        command,
        args,
        {cwd, env: environment, timeout: RUN_TIMEOUT_MS, windowsHide: true},
        (error: any, stdout, stderr) =>
          done({
            failure: typeof error?.code === 'string' ? error.code : null,
            status: error
              ? typeof error.code === 'number'
                ? error.code
                : null
              : 0,
            output: `${stdout}${stderr}`,
          }),
      );
    }),
  list: folder => {
    try {
      return readdirSync(folder);
    } catch {
      return [];
    }
  },
  real: path => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  },
  read: path => {
    try {
      return readFileSync(path, 'latin1');
    } catch {
      return '';
    }
  },
  registry: key =>
    new Promise(done => {
      execFile(
        'reg',
        ['query', key, '/ve'],
        {timeout: RUN_TIMEOUT_MS, windowsHide: true},
        (error, stdout) =>
          done(
            error
              ? null
              : (/\sREG_(?:EXPAND_)?SZ\s+(.*?)\s*$/m.exec(stdout)?.[1] ?? null),
          ),
      );
    }),
  link: (name, target) => {
    const folder = mkdtempSync(join(tmpdir(), 'embedded-react-gdb-'));
    symlinkSync(target, join(folder, name));
    return folder;
  },
  remove: folder => rmSync(folder, {recursive: true, force: true}),
};

/**
 * Checks a GDB before a debug session runs it.
 *
 * @param command  The GDB, as the configuration names it.
 * @param cwd  The folder it runs in.
 * @param environment  Its environment.
 * @param host  The machine. Tests pass a stand-in.
 *
 * @returns The environment to run it in.
 * @throws An error that says what is wrong with it and what to do.
 */
export async function checkGdb(
  command: string,
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv,
  host: Host = hostMachine,
): Promise<CheckedGdb> {
  let probe = await host.run(command, PROBE, cwd, environment);
  let note: string | null = null;
  if (probe.status === DLL_NOT_FOUND) {
    const installed = await registeredPython(command, cwd, environment, host);
    if (installed) {
      environment = withFirst(environment, installed.folder, host);
      note = `${command} runs with Python ${installed.version} from ${installed.folder}.`;
      probe = await host.run(command, PROBE, cwd, environment);
    }
  }
  const version = started(command, cwd, environment, probe, host);
  if (pythonOf(probe.output)) {
    return withInterpreter(command, cwd, host, {
      environment,
      note,
      cleanUp: () => {},
    });
  }
  if (!/Python scripting is not supported/.test(probe.output)) {
    throw new Error(
      `${command} has Python, but could not start it: ${tail(probe.output)}. Check PYTHONHOME and PYTHONPATH in the environment.`,
    );
  }
  const path = findProgram(command, cwd, environment, host);
  const builds = path ? pythonBuilds(path, host) : [];
  if (builds.length) {
    return withInterpreter(
      command,
      cwd,
      host,
      await withPython(command, cwd, environment, path!, builds, host),
    );
  }
  // The Arm GNU Toolchain names it `-py`, xPack's `-py3`.
  const withIt =
    path && (sibling(path, '-py', host) ?? sibling(path, '-py3', host));
  throw new Error(
    `${command} is GDB ${version.join('.')}, built without Python, which the debugger needs. ${
      withIt
        ? `Use ${withIt}, beside it.`
        : `Give "gdb" one that has it: ${otherGdb(host.platform)}.`
    } ${GUIDE}`,
  );
}

/**
 * Finds whether a GDB with Python can start its own debug adapter.
 *
 * @param command  The GDB, as the configuration names it.
 * @param cwd  The folder it runs in.
 * @param host  The machine.
 * @param checked  The GDB's environment, and what there is to say of it so far.
 *
 * @returns The same, with what the session runs it with.
 */
async function withInterpreter(
  command: string,
  cwd: string | undefined,
  host: Host,
  checked: Omit<CheckedGdb, 'interpreter'>,
): Promise<CheckedGdb> {
  const probe = await host.run(command, DAP_PROBE, cwd, checked.environment);
  if (!NO_THREADING.test(probe.output)) {
    return {...checked, interpreter: 'dap'};
  }
  const note = `${command} was built without threading, which GDB's own debug adapter needs, so this session runs it with GDB/MI. It has no disassembly, no memory view and no log message on a C line.`;
  return {
    ...checked,
    interpreter: 'mi',
    note: checked.note ? `${checked.note} ${note}` : note,
  };
}

/**
 * Tells a GDB that ran from one that didn't, or is too old.
 *
 * @param command  The GDB, as the configuration names it.
 * @param cwd  The folder it runs in.
 * @param environment  Its environment.
 * @param probe  How it ran.
 * @param host  The machine.
 *
 * @returns Its version.
 * @throws An error for one that didn't start or is too old.
 */
function started(
  command: string,
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv,
  probe: Ran,
  host: Host,
): Version {
  if (probe.failure === 'ENOENT') {
    throw new Error(
      `${command} was not found. Give "gdb" its full path, or put its folder on PATH.`,
    );
  }
  const line = /^GNU gdb\b.*?(\d+)\.(\d+)[^\s)]*$/m.exec(probe.output);
  if (!line) {
    const python =
      probe.status === DLL_NOT_FOUND
        ? missingPythonDll(command, cwd, environment, host)
        : missingPython(probe);
    if (python) {
      throw new Error(
        `${command} could not start: it is linked against Python ${python}, which isn't installed where it looks. Install that Python, or give "gdb" another: ${otherGdb(host.platform)}. ${GUIDE}`,
      );
    }
    throw new Error(
      probe.status === DLL_NOT_FOUND
        ? `${command} could not start: Windows could not find a DLL it needs. Run it from a Command Prompt to see which.`
        : `${command} could not start: ${tail(probe.output) || probe.failure || `it ended with status ${probe.status}`}.`,
    );
  }
  const version: Version = [Number(line[1]), Number(line[2])];
  if (version[0] < GDB_MAJOR) {
    throw new Error(
      `${command} is GDB ${version.join('.')}. The debugger needs GDB ${GDB_MAJOR} or later, built with Python. Give "gdb" a newer one: ${otherGdb(host.platform)}. ${GUIDE}`,
    );
  }
  return version;
}

/**
 * The Python a program that didn't start was linked against, from the loader's error.
 *
 * @param probe  How it ran.
 *
 * @returns Its version, or null when Python wasn't what the loader missed.
 */
function missingPython(probe: Ran): string | null {
  if (
    !/Library not loaded|error while loading shared libraries/.test(
      probe.output,
    )
  ) {
    return null;
  }
  const named =
    /libpython(\d+\.\d+)|python@(\d+\.\d+)|Python\.framework\/Versions\/(\d+\.\d+)/.exec(
      probe.output,
    );
  return named ? (named[1] ?? named[2] ?? named[3]) : null;
}

/**
 * The Python DLL a Windows program needs and can't find. Windows doesn't say which DLL it missed, so this reads
 * the one the program names and looks for it where Windows does.
 *
 * @param command  The program, as the configuration names it.
 * @param cwd  The folder it runs in.
 * @param environment  Its environment.
 * @param host  The machine.
 *
 * @returns The Python's version, or null when the program needs none or has it.
 */
function missingPythonDll(
  command: string,
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv,
  host: Host,
): string | null {
  const path = findProgram(command, cwd, environment, host);
  const dll = path && /python(\d)(\d+)\.dll/i.exec(host.read(path));
  if (!dll) {
    return null;
  }
  const found = [
    win32.dirname(path!),
    ...pathFolders(environment, cwd, host),
  ].some(folder =>
    host.list(folder).some(name => name.toLowerCase() === dll[0].toLowerCase()),
  );
  return found ? null : `${dll[1]}.${dll[2]}`;
}

/**
 * An installed Python whose DLL a Windows program needs and can't find. Python's installer doesn't put its folder
 * on PATH unless asked, so this reads the folder from the registry, the current user's install first.
 *
 * @param command  The program, as the configuration names it.
 * @param cwd  The folder it runs in.
 * @param environment  Its environment.
 * @param host  The machine.
 *
 * @returns The Python's version and the folder that holds its DLL, or null when it isn't installed.
 */
async function registeredPython(
  command: string,
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv,
  host: Host,
): Promise<{version: string; folder: string} | null> {
  const version = missingPythonDll(command, cwd, environment, host);
  const folder = version && (await registeredFolder(version, host));
  return folder ? {version: version!, folder} : null;
}

/**
 * The folder of a Python version installed on Windows, from the registry, the current user's install first.
 * Python's installer doesn't put its folder on PATH unless asked.
 *
 * @param version  The version, as `3.8`.
 * @param host  The machine.
 *
 * @returns The folder that holds its DLL, or null when it isn't installed.
 */
async function registeredFolder(
  version: string,
  host: Host,
): Promise<string | null> {
  const dll = `python${version.replace('.', '')}.dll`;
  for (const hive of ['HKCU', 'HKLM']) {
    const value = await host.registry(
      `${hive}\\Software\\Python\\PythonCore\\${version}\\InstallPath`,
    );
    const folder = value?.replace(/[\\/]+$/, '');
    if (folder && host.list(folder).some(name => name.toLowerCase() === dll)) {
      return folder;
    }
  }
  return null;
}

/**
 * The Python version the probe printed.
 *
 * @param output  What GDB printed.
 *
 * @returns The version, or null with no Python.
 */
function pythonOf(output: string): string | null {
  const at = output.lastIndexOf(PYTHON_MARK);
  return at < 0 ? null : output.slice(at + PYTHON_MARK.length).split(/\s/)[0];
}

/**
 * Runs Espressif's GDB with a Python it has a build for.
 *
 * @param command  The GDB, as the configuration names it.
 * @param cwd  The folder it runs in.
 * @param environment  Its environment.
 * @param path  Where the GDB is.
 * @param builds  The Python versions it has builds for, newest first.
 * @param host  The machine.
 *
 * @returns The environment that gives it one.
 * @throws An error when the machine has none of them.
 */
async function withPython(
  command: string,
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv,
  path: string,
  builds: Version[],
  host: Host,
): Promise<CheckedGdb> {
  const windows = host.platform === 'win32';
  const paths = windows ? win32 : posix;
  const python = windows ? 'python.exe' : 'python3';
  const has = (version: string) =>
    builds.some(build => build.join('.') === version);
  const versionIn = async (folder: string): Promise<string | null> => {
    if (!host.list(folder).includes(python)) {
      return null;
    }
    const ran = await host.run(
      paths.join(folder, python),
      ['-c', PYTHON_VERSION],
      cwd,
      environment,
    );
    return ran.status === 0 ? ran.output.trim() : null;
  };
  const attempt = async (
    folder: string,
    made: boolean,
  ): Promise<CheckedGdb | null> => {
    const changed = withFirst(environment, folder, host);
    const probe = await host.run(command, PROBE, cwd, changed);
    const version = pythonOf(probe.output);
    if (!version) {
      if (made) {
        host.remove(folder);
      }
      return null;
    }
    return {
      environment: changed,
      interpreter: 'dap',
      note: `${command} runs with Python ${version}.`,
      cleanUp: () => {
        if (made) {
          host.remove(folder);
        }
      },
    };
  };

  // ESP-IDF's own Python first, then any on PATH.
  for (const folder of [
    ...idfPythons(environment, host),
    ...pathFolders(environment, cwd, host),
  ]) {
    const version = await versionIn(folder);
    const found = version && has(version) && (await attempt(folder, false));
    if (found) {
      return found;
    }
  }
  // On Windows, an installed Python of a version it has a build for, whose folder isn't on PATH.
  if (windows) {
    for (const build of builds) {
      const folder = await registeredFolder(build.join('.'), host);
      const found = folder && (await attempt(folder, false));
      if (found) {
        return found;
      }
    }
  } else {
    // A `python3.12` beside a `python3` of another version is run through a link named `python3`.
    for (const build of builds) {
      const name = `python${build.join('.')}`;
      const folder = pathFolders(environment, cwd, host).find(candidate =>
        host.list(candidate).includes(name),
      );
      const found =
        folder &&
        (await attempt(host.link(python, paths.join(folder, name)), true));
      if (found) {
        return found;
      }
    }
  }

  const first = pathFolders(environment, cwd, host).find(folder =>
    host.list(folder).includes(python),
  );
  const firstVersion = first && (await versionIn(first));
  const oldest = builds.at(-1)!.join('.');
  const newest = builds[0].join('.');
  throw new Error(
    `${command} has builds for Python ${oldest} to ${newest}, and ${
      firstVersion
        ? `the Python on PATH is ${firstVersion}`
        : 'PATH has no Python'
    }, so it ran with none. Install a Python from ${oldest} to ${newest}. ${paths.dirname(path)} lists the builds.`,
  );
}

/**
 * The Python versions Espressif's GDB has builds for.
 *
 * @param path  Where the GDB is.
 * @param host  The machine.
 *
 * @returns The versions, newest first. None for any other GDB.
 */
function pythonBuilds(path: string, host: Host): Version[] {
  const paths = host.platform === 'win32' ? win32 : posix;
  return host
    .list(paths.dirname(path))
    .map(name => /-gdb-(\d+)\.(\d+)(?:\.exe)?$/i.exec(name))
    .filter(match => match !== null)
    .map((match): Version => [Number(match[1]), Number(match[2])])
    .sort((left, right) => right[0] - left[0] || right[1] - left[1]);
}

/**
 * The folders of the Pythons ESP-IDF's installer made.
 *
 * @param environment  GDB's environment.
 * @param host  The machine.
 *
 * @returns The folders that hold each one's `python3`, the exported one first.
 */
function idfPythons(environment: NodeJS.ProcessEnv, host: Host): string[] {
  const paths = host.platform === 'win32' ? win32 : posix;
  const programs = host.platform === 'win32' ? 'Scripts' : 'bin';
  const tools =
    variable(environment, 'IDF_TOOLS_PATH', host) ??
    paths.join(host.home, '.espressif');
  const all = paths.join(tools, 'python_env');
  const exported = variable(environment, 'IDF_PYTHON_ENV_PATH', host);
  return [
    ...(exported ? [exported] : []),
    ...host
      .list(all)
      .sort()
      .reverse()
      .map(name => paths.join(all, name)),
  ].map(folder => paths.join(folder, programs));
}

/**
 * Where a program is.
 *
 * @param command  The program, as a path or a name on PATH.
 * @param cwd  The folder a relative path is from.
 * @param environment  The environment whose PATH is searched.
 * @param host  The machine.
 *
 * @returns Its path with links followed, or null when it isn't found.
 */
function findProgram(
  command: string,
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv,
  host: Host,
): string | null {
  const windows = host.platform === 'win32';
  const paths = windows ? win32 : posix;
  const folders = /[\\/]/.test(command)
    ? ['']
    : pathFolders(environment, cwd, host);
  const endings = windows
    ? ['', ...(variable(environment, 'PATHEXT', host) ?? '.EXE').split(';')]
    : [''];
  for (const folder of folders) {
    for (const ending of endings) {
      const candidate = paths.resolve(cwd ?? '.', folder, command + ending);
      const name = paths.basename(candidate);
      const found = host
        .list(paths.dirname(candidate))
        .find(entry =>
          windows ? entry.toLowerCase() === name.toLowerCase() : entry === name,
        );
      if (found) {
        return host.real(paths.join(paths.dirname(candidate), found));
      }
    }
  }
  return null;
}

/**
 * A program beside another, named as it is with something added.
 *
 * @param path  The program.
 * @param added  What the other's name adds.
 * @param host  The machine.
 *
 * @returns The other's path, or null when there is none.
 */
function sibling(path: string, added: string, host: Host): string | null {
  const paths = host.platform === 'win32' ? win32 : posix;
  const ending = /\.exe$/i.exec(path)?.[0] ?? '';
  const name = paths.basename(path, ending) + added + ending;
  return host.list(paths.dirname(path)).includes(name)
    ? paths.join(paths.dirname(path), name)
    : null;
}

/**
 * An environment variable, whatever its case on Windows.
 *
 * @param environment  The environment.
 * @param name  The variable.
 * @param host  The machine.
 *
 * @returns Its name there and its value, or undefined.
 */
function variable(
  environment: NodeJS.ProcessEnv,
  name: string,
  host: Host,
): string | undefined {
  return environment[variableName(environment, name, host)] || undefined;
}

function variableName(
  environment: NodeJS.ProcessEnv,
  name: string,
  host: Host,
): string {
  if (host.platform !== 'win32') {
    return name;
  }
  return (
    Object.keys(environment).find(
      key => key.toUpperCase() === name.toUpperCase(),
    ) ?? name
  );
}

/**
 * The folders on PATH.
 *
 * @param environment  The environment.
 * @param cwd  The folder the program runs in, which an empty entry means anywhere but on Windows.
 * @param host  The machine.
 *
 * @returns The folders, in order.
 */
function pathFolders(
  environment: NodeJS.ProcessEnv,
  cwd: string | undefined,
  host: Host,
): string[] {
  const value = variable(environment, 'PATH', host);
  if (value === undefined) {
    return [];
  }
  return host.platform === 'win32'
    ? value.split(win32.delimiter).filter(Boolean)
    : value.split(posix.delimiter).map(folder => folder || cwd || '.');
}

/**
 * An environment with a folder first on PATH.
 *
 * @param environment  The environment.
 * @param folder  The folder.
 * @param host  The machine.
 *
 * @returns The new environment.
 */
function withFirst(
  environment: NodeJS.ProcessEnv,
  folder: string,
  host: Host,
): NodeJS.ProcessEnv {
  const paths = host.platform === 'win32' ? win32 : posix;
  const value = variable(environment, 'PATH', host);
  return {
    ...environment,
    [variableName(environment, 'PATH', host)]:
      value === undefined ? folder : `${folder}${paths.delimiter}${value}`,
  };
}

/**
 * A GDB with Python that debugs Arm boards, for a toolchain whose own can't.
 *
 * @param platform  The machine's system.
 *
 * @returns What to install, as a message says it.
 */
function otherGdb(platform: NodeJS.Platform): string {
  switch (platform) {
    case 'darwin':
      return "Homebrew's gdb (brew install gdb)";
    case 'win32':
      return "xPack's arm-none-eabi-gdb-py3";
    default:
      return "your system's gdb-multiarch";
  }
}

/**
 * The end of what a program printed, on one line.
 *
 * @param output  What it printed.
 *
 * @returns Its last lines.
 */
function tail(output: string): string {
  return output
    .trim()
    .split(/\s*\n\s*/)
    .slice(-LINES_KEPT)
    .join(' / ')
    .slice(-OUTPUT_KEPT);
}
