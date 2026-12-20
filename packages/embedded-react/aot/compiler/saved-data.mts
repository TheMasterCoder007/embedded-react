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

/*
 * Saved data: `const Saved = savedData<AppData>({brightness: 80, vesselName: 'Boat'})` at module level. The app
 * declares its own fields, each with a default, and the firmware only stores them, through the standard `storage`
 * native module: a get, a set and a remove, keyed by the field's name. The module is optional, so an app loads on a
 * firmware without it and its fields hold their defaults.
 *
 * Flow B: the declaration is rewritten here as an object with a getter and a setter for each field, which the
 * module-state pass compiles as it does any other. A field starts from what boot loads from storage (SAVED_START),
 * its setter stores a value that changed, and `clearSavedData(Saved)` is a method that removes every field. A
 * `useState` or a `useRef` that starts from a field starts from its default and is set in a mount effect, so it
 * reads what the field holds when its component is built.
 *
 * Flow A: the bundler passes savedData() each field's type, which the bundle's erased types can't.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {traverse} from '@babel/core';
import {parse, parseExpression} from '@babel/parser';
import {SAVED_START} from './boot.mts';
import {aotError, locateError} from './diagnostics.mts';
import {
  collectNativeModules,
  declaredMembers,
  MAX_OPTIONAL_MODULES,
} from './native-modules.mts';
import type {NodePath} from '@babel/core';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';
import type {NativeModule} from './native-modules.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** What a saved field holds. */
export type SavedType = 'int' | 'float' | 'bool' | 'string';

/** One field of the app's saved data. */
export interface SavedField {
  /** Its name, which is also its key in storage. */
  name: string;
  type: SavedType;
  /** What it holds until something is stored. */
  initial: number | boolean | string;
}

/** The app's saved data: the const it is bound to, and its fields in the order they are declared. */
export interface SavedData {
  binding: string;
  fields: SavedField[];
}

/** The members of an interface the file doesn't declare itself, null when it can't be found. */
type FindMembers = (name: string) => t.TSTypeElement[] | string | null;

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The function an app declares its saved data with, and the one that removes it. */
const SAVED_DATA = 'savedData';
const CLEAR_SAVED_DATA = 'clearSavedData';

/** The name the storage module is read by, which no app name can take. */
export const STORAGE_BINDING = '__erStorage';

/** The module's name and version, as the firmware registers it. */
export const STORAGE_MODULE = 'storage';
export const STORAGE_VERSION = 1;

/**
 * The storage module a firmware implements, once, for every app's saved data. A boolean is stored as an integer.
 * `native-header` turns this into runtime/storage_module.h.
 */
export const STORAGE_SOURCE = `import {nativeModule} from 'embedded-react';
import type {Int} from 'embedded-react';

/** Keeps an app's saved data through a power cycle, each value under its field's name. */
export interface Storage {
  /** The integer stored under a key, or \`fallback\` when there is none or it isn't an integer. */
  getInt(key: string, fallback: Int): Int;
  setInt(key: string, value: Int): void;
  /** The number stored under a key, or \`fallback\` when there is none or it isn't a number. */
  getFloat(key: string, fallback: number): number;
  setFloat(key: string, value: number): void;
  /** The string stored under a key, or \`fallback\` when there is none or it isn't a string. */
  getString(key: string, fallback: string): string;
  setString(key: string, value: string): void;
  /** Removes what is stored under a key, whatever its type. */
  remove(key: string): void;
}

export const Storage = nativeModule.optional<Storage>('${STORAGE_MODULE}', ${STORAGE_VERSION});
`;

/** The longest field name: the shortest key limit among the stores a firmware is likely to use (ESP-IDF's NVS). */
export const MAX_KEY_LENGTH = 15;

/** The most bytes a saved string holds: what Flow B copies from a native call. */
export const MAX_STRING_BYTES = 255;

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const INT_MIN = -(2 ** 31);
const INT_MAX = 2 ** 31 - 1;

const DECLARATION_HINT =
  "declare it at module level: const Saved = savedData<AppData>({brightness: 80, name: ''})";

const TYPES_HINT =
  'a saved field is an Int, a number, a boolean or a string. Keep a list or a record as fields of their own.';

/** What a field's type is called. */
const TYPE_NAMES: Record<SavedType, string> = {
  int: 'an Int',
  float: 'a number',
  bool: 'a boolean',
  string: 'a string',
};

/** The storage module's getter and setter for each type. */
const ACCESSORS: Record<SavedType, {get: string; set: string}> = {
  int: {get: 'getInt', set: 'setInt'},
  bool: {get: 'getInt', set: 'setInt'},
  float: {get: 'getFloat', set: 'setFloat'},
  string: {get: 'getString', set: 'setString'},
};

/** The code savedData() is given for each type in Flow A. */
const TYPE_CODES: Record<SavedType, string> = {
  int: 'i',
  float: 'f',
  bool: 'b',
  string: 's',
};

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * An error at a node.
 *
 * @param node  The node.
 * @param message  What is refused.
 * @param hint  How to write it instead.
 *
 * @returns The error.
 */
function refusal(node: t.Node, message: string, hint: string): AotError {
  const error = aotError(message, hint);
  locateError(error, node.loc?.start);
  return error;
}

/**
 * An expression with its parentheses and type assertions taken off.
 *
 * @param node  The expression.
 *
 * @returns The expression inside.
 */
function unwrapped(node: t.Node): t.Node {
  let inner = node;
  while (
    inner.type === 'ParenthesizedExpression' ||
    inner.type === 'TSAsExpression' ||
    inner.type === 'TSSatisfiesExpression' ||
    inner.type === 'TSNonNullExpression'
  ) {
    inner = inner.expression;
  }
  return inner;
}

/**
 * Whether a node is a call of a function by its bare name.
 *
 * @param node  The node.
 * @param name  The function's name.
 *
 * @returns True when it is.
 */
const isCallOf = (
  node: t.Node | null | undefined,
  name: string,
): node is t.CallExpression =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'Identifier' &&
  node.callee.name === name;

/**
 * Every child node of a node.
 *
 * @param node  The node.
 *
 * @returns Its children.
 */
function childrenOf(node: t.Node): t.Node[] {
  const children: t.Node[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'extra' || !value || typeof value !== 'object')
      continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof (child as t.Node).type === 'string') {
        children.push(child as t.Node);
      }
    }
  }
  return children;
}

/**
 * The savedData() calls a program holds, at any depth.
 *
 * @param node  The node to search.
 * @param found  Collects the calls.
 *
 * @returns The calls.
 */
function savedCallsIn(
  node: t.Node,
  found: t.CallExpression[] = [],
): t.CallExpression[] {
  if (isCallOf(node, SAVED_DATA)) found.push(node);
  childrenOf(node).forEach(child => savedCallsIn(child, found));
  return found;
}

/**
 * The first identifier of a name in a tree, whatever it names.
 *
 * @param node  The tree.
 * @param name  The name.
 *
 * @returns The identifier, or null.
 */
function identifierIn(node: t.Node, name: string): t.Node | null {
  if (
    (node.type === 'Identifier' || node.type === 'JSXIdentifier') &&
    node.name === name
  ) {
    return node;
  }
  for (const child of childrenOf(node)) {
    const found = identifierIn(child, name);
    if (found) return found;
  }
  return null;
}

/**
 * The module-level declarations of saved data.
 *
 * @param program  The program.
 *
 * @returns Each declarator and the statement it is in.
 */
function declarationsOf(
  program: t.Program,
): {declarator: t.VariableDeclarator; call: t.CallExpression}[] {
  const found: {declarator: t.VariableDeclarator; call: t.CallExpression}[] =
    [];
  for (const statement of program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations) {
      const initial = declarator.init && unwrapped(declarator.init);
      if (!isCallOf(initial, SAVED_DATA)) continue;
      if (declaration.kind !== 'const' || declarator.id.type !== 'Identifier') {
        throw refusal(
          declarator,
          'AOT: saved data must be bound to a const',
          DECLARATION_HINT + '.',
        );
      }
      found.push({declarator, call: initial});
    }
  }
  return found;
}

/**
 * A default's value, when it is written as a literal.
 *
 * @param node  The default.
 *
 * @returns The value and whether a number is written as a fraction, or null.
 */
function literalOf(
  node: t.Node,
): {value: number | boolean | string; isFraction: boolean} | null {
  const inner = unwrapped(node);
  if (inner.type === 'BooleanLiteral' || inner.type === 'StringLiteral') {
    return {value: inner.value, isFraction: false};
  }
  if (
    inner.type === 'TemplateLiteral' &&
    !inner.expressions.length &&
    inner.quasis.length === 1 &&
    typeof inner.quasis[0].value.cooked === 'string'
  ) {
    return {value: inner.quasis[0].value.cooked, isFraction: false};
  }
  const negated =
    inner.type === 'UnaryExpression' &&
    (inner.operator === '-' || inner.operator === '+');
  const number = negated ? unwrapped(inner.argument) : inner;
  if (number.type !== 'NumericLiteral') return null;
  const raw = typeof number.extra?.raw === 'string' ? number.extra.raw : '';
  return {
    value: negated && inner.operator === '-' ? -number.value : number.value,
    isFraction:
      !Number.isInteger(number.value) ||
      (/[.eE]/.test(raw) && !/^0[xX]/.test(raw)),
  };
}

/**
 * A field's type, as the interface declares it.
 *
 * @param member  The interface's member.
 * @param interfaceName  The interface's name, for errors.
 *
 * @returns Its name and type.
 */
function declaredField(
  member: t.TSTypeElement,
  interfaceName: string,
): {name: string; type: SavedType} {
  if (
    member.type !== 'TSPropertySignature' ||
    member.computed ||
    (member.key.type !== 'Identifier' && member.key.type !== 'StringLiteral')
  ) {
    throw refusal(
      member,
      `AOT: ${interfaceName} has a member that isn't a plain field`,
      'declare each saved field as a name and a type: brightness: Int;',
    );
  }
  const name =
    member.key.type === 'Identifier' ? member.key.name : member.key.value;
  if (member.optional) {
    throw refusal(
      member,
      `AOT: the saved field ${name} is optional`,
      'every saved field has a default, so declare it without the `?`.',
    );
  }
  const type = member.typeAnnotation?.typeAnnotation;
  switch (type?.type) {
    case 'TSNumberKeyword':
      return {name, type: 'float'};
    case 'TSBooleanKeyword':
      return {name, type: 'bool'};
    case 'TSStringKeyword':
      return {name, type: 'string'};
    case 'TSTypeReference':
      if (
        type.typeName.type === 'Identifier' &&
        type.typeName.name === 'Int' &&
        !type.typeParameters
      ) {
        return {name, type: 'int'};
      }
  }
  throw refusal(
    member,
    `AOT: the saved field ${name} has a type that can't be saved`,
    TYPES_HINT,
  );
}

/**
 * The fields an interface declares, by name, in order.
 *
 * @param call  The savedData() call.
 * @param program  The program the call is in.
 * @param findMembers  Finds an interface the program doesn't declare.
 *
 * @returns The fields, or null when the call names no type.
 */
function declaredFields(
  call: t.CallExpression,
  program: t.Program,
  findMembers: FindMembers,
): Map<string, SavedType> | null {
  const parameters = call.typeParameters?.params;
  if (!parameters?.length) return null;
  const [type] = parameters;
  let members: t.TSTypeElement[] | string | null;
  let interfaceName = 'the saved data';
  if (type.type === 'TSTypeLiteral') {
    members = type.members;
  } else if (
    type.type === 'TSTypeReference' &&
    type.typeName.type === 'Identifier' &&
    !type.typeParameters
  ) {
    interfaceName = type.typeName.name;
    members =
      declaredMembers(program, interfaceName) ?? findMembers(interfaceName);
  } else {
    members = "the type isn't an interface";
  }
  if (typeof members === 'string') {
    throw refusal(
      type,
      `AOT: savedData() can't read its type: ${members}`,
      'give it an interface of fields: interface AppData { brightness: Int; }',
    );
  }
  if (!members) {
    throw refusal(
      type,
      `AOT: savedData() can't find the interface ${interfaceName}`,
      'declare the interface in the same file, or import it from a local .ts file.',
    );
  }
  const fields = new Map<string, SavedType>();
  for (const member of members) {
    const field = declaredField(member, interfaceName);
    fields.set(field.name, field.type);
  }
  return fields;
}

/**
 * Checks a field's name: it is the key the firmware stores it under.
 *
 * @param name  The name.
 * @param at  Where an error points.
 */
function checkName(name: string, at: t.Node): void {
  if (!FIELD_NAME.test(name)) {
    throw refusal(
      at,
      `AOT: the saved field "${name}" has a name storage can't use as a key`,
      'name it with letters, digits and underscores, starting with a letter.',
    );
  }
  if (name.length > MAX_KEY_LENGTH) {
    throw refusal(
      at,
      `AOT: the saved field "${name}" has a name of ${name.length} characters, but a key holds ${MAX_KEY_LENGTH}`,
      'shorten it. The name is the key the firmware stores the field under, so renaming it later starts the field at its default again.',
    );
  }
}

/**
 * A field's default, checked against its type.
 *
 * @param name  The field's name.
 * @param node  The default.
 * @param declared  The type its interface gives it, if it has one.
 *
 * @returns The field.
 */
function fieldOf(
  name: string,
  node: t.Node,
  declared: SavedType | undefined,
): SavedField {
  const literal = literalOf(node);
  if (!literal) {
    throw refusal(
      node,
      `AOT: the default of the saved field ${name} isn't a literal`,
      'give each saved field a number, a boolean or a string as its default.',
    );
  }
  const {value, isFraction} = literal;
  const written: SavedType =
    typeof value === 'boolean'
      ? 'bool'
      : typeof value === 'string'
        ? 'string'
        : isFraction
          ? 'float'
          : 'int';
  // A whole number is a number's default too.
  const type = declared ?? written;
  if (type !== written && !(type === 'float' && written === 'int')) {
    throw refusal(
      node,
      `AOT: the saved field ${name} is ${TYPE_NAMES[type]}, but its default is ${TYPE_NAMES[written]}`,
      type === 'int'
        ? 'give an Int a whole number as its default, or declare the field as a number.'
        : `give it ${TYPE_NAMES[type]} as its default.`,
    );
  }
  if (
    type === 'int' &&
    ((value as number) < INT_MIN || (value as number) > INT_MAX)
  ) {
    throw refusal(
      node,
      `AOT: the default of the saved field ${name} is past what an Int holds`,
      'an Int is a 32-bit whole number. Declare the field as a number to hold more, less exactly.',
    );
  }
  if (type === 'float' && !Number.isFinite(value as number)) {
    throw refusal(
      node,
      `AOT: the default of the saved field ${name} isn't a number`,
      'give it a finite number.',
    );
  }
  if (
    type === 'string' &&
    Buffer.byteLength(value as string, 'utf8') > MAX_STRING_BYTES
  ) {
    throw refusal(
      node,
      `AOT: the default of the saved field ${name} is longer than the ${MAX_STRING_BYTES} bytes a saved string holds`,
      'shorten it.',
    );
  }
  return {name, type, initial: value};
}

/**
 * The fields a savedData() call declares: each default, typed by the interface when the call names one.
 *
 * @param call  The call.
 * @param program  The program it is in, types and all.
 * @param findMembers  Finds an interface the program doesn't declare.
 *
 * @returns The fields, in the order the defaults are written.
 */
function fieldsOf(
  call: t.CallExpression,
  program: t.Program,
  findMembers: FindMembers,
): SavedField[] {
  const [defaults, ...extra] = call.arguments;
  const object = defaults && unwrapped(defaults);
  if (object?.type !== 'ObjectExpression' || extra.length) {
    throw refusal(
      call,
      'AOT: savedData() takes one object of defaults',
      DECLARATION_HINT + '.',
    );
  }
  const declared = declaredFields(call, program, findMembers);
  const fields: SavedField[] = [];
  const names = new Set<string>();
  for (const property of object.properties) {
    if (
      property.type !== 'ObjectProperty' ||
      property.computed ||
      (property.key.type !== 'Identifier' &&
        property.key.type !== 'StringLiteral')
    ) {
      throw refusal(
        property,
        'AOT: the defaults of saved data are plain fields',
        'write each as a name and a literal: {brightness: 80}.',
      );
    }
    const name =
      property.key.type === 'Identifier'
        ? property.key.name
        : property.key.value;
    checkName(name, property.key);
    if (names.has(name)) {
      throw refusal(
        property,
        `AOT: the saved field ${name} has two defaults`,
        'give each field one default.',
      );
    }
    if (declared && !declared.has(name)) {
      throw refusal(
        property,
        `AOT: ${name} has a default, but the interface has no such field`,
        `declare it in the interface, or take the default out.`,
      );
    }
    names.add(name);
    fields.push(fieldOf(name, property.value, declared?.get(name)));
  }
  for (const name of declared?.keys() ?? []) {
    if (!names.has(name)) {
      throw refusal(
        object,
        `AOT: the saved field ${name} has no default`,
        `give every field of the interface a default: {${name}: …}.`,
      );
    }
  }
  if (!fields.length) {
    throw refusal(
      object,
      'AOT: savedData() is given no fields',
      DECLARATION_HINT + '.',
    );
  }
  return fields;
}

/**
 * The storage module, as an app that declared it itself would give it.
 *
 * @returns The module.
 */
export function storageModule(): NativeModule {
  const program = parse(STORAGE_SOURCE, {
    sourceType: 'module',
    plugins: ['typescript'],
  }).program;
  return collectNativeModules(program).get('Storage')!;
}

/**
 * Reads the app's saved data from its program, before the types are stripped, and gives the compile the storage
 * module its reads and writes call.
 *
 * @param program  The app's program, with its other files merged in.
 * @param nativeModules  The app's native modules (see collectNativeModules), which takes the storage module.
 * @param sourceFiles  The files the app imports, by path.
 *
 * @returns The saved data, or null when the app declares none.
 */
export function collectSavedData(
  program: t.Program,
  nativeModules: Map<string, NativeModule>,
  sourceFiles: Record<string, string> = {},
): SavedData | null {
  const declarations = declarationsOf(program);
  const declared = new Set(declarations.map(({call}) => call));
  const stray = savedCallsIn(program).find(call => !declared.has(call));
  if (stray) {
    throw refusal(
      stray,
      'AOT: savedData() is called outside a module-level const',
      DECLARATION_HINT + '.',
    );
  }
  if (!declarations.length) return null;
  if (declarations.length > 1) {
    throw refusal(
      declarations[1].declarator,
      'AOT: an app declares its saved data once',
      'keep every saved field in one savedData() call.',
    );
  }
  const [{declarator, call}] = declarations;
  const reserved = identifierIn(program, STORAGE_BINDING);
  if (reserved) {
    throw refusal(
      reserved,
      `AOT: the name ${STORAGE_BINDING} is the one saved data reads the storage module by`,
      'give it another name.',
    );
  }
  // An interface imported as a type isn't merged into the program, so it is read from its file.
  const findMembers: FindMembers = name => {
    for (const source of Object.values(sourceFiles)) {
      const members = savedInterfaceIn(source, name);
      if (members) return members;
    }
    return null;
  };
  const fields = fieldsOf(call, program, findMembers);

  const taken = [...nativeModules.values()].find(
    module => module.name === STORAGE_MODULE,
  );
  if (taken) {
    throw refusal(
      call,
      `AOT: the app declares a native module named "${STORAGE_MODULE}", which saved data uses`,
      "savedData() calls the firmware's storage module itself. Take the declaration out, or name the module something else.",
    );
  }
  const module = storageModule();
  const optionalCount = new Set(
    [...nativeModules.values()].filter(other => other.optional !== null),
  ).size;
  if (optionalCount === MAX_OPTIONAL_MODULES) {
    throw refusal(
      call,
      `AOT: saved data needs an optional native module, and the app already declares ${MAX_OPTIONAL_MODULES}`,
      'declare one optional module fewer.',
    );
  }
  module.optional = optionalCount;
  nativeModules.set(STORAGE_BINDING, module);
  return {binding: (declarator.id as t.Identifier).name, fields};
}

/**
 * A literal as source text.
 *
 * @param field  The field whose default it is.
 *
 * @returns The text.
 */
function literalText(field: SavedField): string {
  if (field.type === 'string' || field.type === 'bool') {
    return JSON.stringify(field.initial);
  }
  const text = String(field.initial);
  // A number's default is written as a fraction, which makes its slot a float.
  const fraction =
    field.type === 'float' && !/[.eE]/.test(text) ? `${text}.0` : text;
  return (field.initial as number) < 0 || Object.is(field.initial, -0)
    ? `(${fraction})`
    : fraction;
}

/** The field a saved field's value is kept in, behind its getter and setter. */
const slotOf = (field: SavedField): string => `$${field.name}`;

/** The method clearSavedData() calls. */
const CLEAR_METHOD = '$clear';

/**
 * The object a savedData() declaration becomes.
 *
 * @param fields  Its fields.
 *
 * @returns The object's source.
 */
function objectSource(fields: SavedField[]): string {
  const storage = STORAGE_BINDING;
  const members: string[] = [];
  for (const field of fields) {
    const key = JSON.stringify(field.name);
    const slot = slotOf(field);
    const initial = literalText(field);
    const {get, set} = ACCESSORS[field.type];
    // A boolean is stored as an integer.
    const stored =
      field.type === 'bool'
        ? `${storage}.${get}(${key}, ${field.initial ? 1 : 0}) !== 0`
        : `${storage}.${get}(${key}, ${initial})`;
    const next = field.type === 'int' ? 'Math.trunc(value)' : 'value';
    members.push(
      `${slot}: ${SAVED_START}(${storage}.available ? ${stored} : ${initial}, ${initial}, ${key})`,
      `get ${field.name}() { return this.${slot}; }`,
      // Storing what is already there would wear the flash for nothing. The value is stored before the field is
      // set, since it may be worked out from the field: Saved.on = !Saved.on.
      `set ${field.name}(value) {
        if (${next} !== this.${slot}) {
          if (${storage}.available) {
            ${storage}.${set}(${key}, ${field.type === 'bool' ? 'value ? 1 : 0' : next});
          }
          this.${slot} = ${next};
        }
      }`,
    );
  }
  members.push(
    `${CLEAR_METHOD}() {
      ${fields.map(field => `this.${slotOf(field)} = ${literalText(field)};`).join('\n')}
      if (${storage}.available) {
        ${fields.map(field => `${storage}.remove(${JSON.stringify(field.name)});`).join('\n')}
      }
    }`,
  );
  return `({${members.join(',\n')}})`;
}

/**
 * Gives every node of a generated tree the location of the source it stands for.
 *
 * @param node  The generated tree.
 * @param from  The node it stands for.
 *
 * @returns The tree.
 */
function locatedAt<Node extends t.Node>(node: Node, from: t.Node): Node {
  const visit = (each: t.Node): void => {
    each.loc = from.loc;
    each.start = from.start;
    each.end = from.end;
    childrenOf(each).forEach(visit);
  };
  visit(node);
  return node;
}

/**
 * Parses generated source as an expression that stands for a node of the app.
 *
 * @param source  The source.
 * @param from  The node it stands for.
 *
 * @returns The expression.
 */
const generated = (source: string, from: t.Node): t.Expression => {
  let expression: t.Expression = parseExpression(source);
  while (expression.type === 'ParenthesizedExpression') {
    expression = expression.expression;
  }
  return locatedAt(expression, from);
};

/**
 * A deep copy of a node.
 *
 * @param node  The node.
 *
 * @returns The copy.
 */
const copyOf = <Node extends t.Node>(node: Node): Node => structuredClone(node);

/**
 * Rewrites the app's saved data for the passes after it: the declaration as an object with a getter and a setter
 * for each field, `clearSavedData(Saved)` as a call of its clear method, and each `useState` or `useRef` that starts
 * from a field as one that starts from the default and is set when its component is built.
 *
 * @param ast  The parsed app, its types stripped.
 * @param saved  The app's saved data (see collectSavedData), or null when it has none.
 */
export function lowerSavedData(ast: t.File, saved: SavedData | null): void {
  if (!saved) {
    refuseClears(ast, null);
    return;
  }
  const {binding, fields} = saved;
  const byName = new Map(fields.map(field => [field.name, field]));

  // The declaration.
  for (const {declarator, call} of declarationsOf(ast.program)) {
    declarator.init = generated(objectSource(fields), call);
  }

  /** The field a member expression reads, when it reads one of the saved data's. */
  const fieldRead = (path: NodePath): SavedField | null => {
    const {node} = path;
    if (
      node.type !== 'MemberExpression' ||
      node.object.type !== 'Identifier' ||
      node.object.name !== binding ||
      path.scope.getBinding(binding)?.scope.block.type !== 'Program'
    ) {
      return null;
    }
    const name = node.computed
      ? node.property.type === 'StringLiteral'
        ? node.property.value
        : null
      : node.property.type === 'Identifier'
        ? node.property.name
        : null;
    return (name !== null && byName.get(name)) || null;
  };

  traverse.cache.clear();
  const starts: {
    declaration: NodePath;
    /** Sets the state or the ref: its last expression is replaced by the value. */
    assignment: string;
    value: t.Expression;
  }[] = [];
  /** The setter names made here, which the scope doesn't know yet. */
  const taken = new Set<string>();
  traverse(ast, {
    MemberExpression(path) {
      // Module code runs before boot loads the fields.
      const field = fieldRead(path);
      if (field && !path.getFunctionParent()) {
        throw refusal(
          path.node,
          `AOT: the saved field ${field.name} is used at module level, before it is loaded`,
          `read ${binding}.${field.name} in a component, a handler or a function instead.`,
        );
      }
    },
    CallExpression(path) {
      const {node} = path;
      // clearSavedData(Saved) is the object's clear method.
      if (
        node.callee.type === 'Identifier' &&
        node.callee.name === CLEAR_SAVED_DATA
      ) {
        const [argument, ...extra] = node.arguments;
        if (
          extra.length ||
          argument?.type !== 'Identifier' ||
          argument.name !== binding ||
          path.scope.getBinding(binding)?.scope.block.type !== 'Program'
        ) {
          throw refusal(
            node,
            'AOT: clearSavedData() takes the saved data',
            `pass it the const savedData() is bound to: clearSavedData(${binding}).`,
          );
        }
        path.replaceWith(generated(`${binding}.${CLEAR_METHOD}()`, node));
        path.skip();
        return;
      }

      // useState(Saved.brightness) and useRef(Saved.brightness): the hook starts from the default, and a mount
      // effect sets it from the field.
      const hook =
        node.callee.type === 'Identifier'
          ? node.callee.name
          : node.callee.type === 'MemberExpression' &&
              !node.callee.computed &&
              node.callee.property.type === 'Identifier'
            ? node.callee.property.name
            : null;
      if (
        (hook !== 'useState' && hook !== 'useRef') ||
        node.arguments.length !== 1
      ) {
        return;
      }
      const declaratorPath = path.parentPath;
      if (!declaratorPath.isVariableDeclarator()) return;
      const target = declaratorPath.node.id;
      const isState =
        hook === 'useState' &&
        target.type === 'ArrayPattern' &&
        target.elements[0]?.type === 'Identifier' &&
        (!target.elements[1] || target.elements[1].type === 'Identifier');
      const isRef = hook === 'useRef' && target.type === 'Identifier';
      const declaration = declaratorPath.parentPath;
      if ((!isState && !isRef) || !declaration.parentPath?.isBlockStatement()) {
        return;
      }
      // A lazy start is its function's value.
      const argumentPath = path.get('arguments')[0];
      const lazy =
        isState &&
        argumentPath.isArrowFunctionExpression() &&
        !argumentPath.node.params.length &&
        argumentPath.node.body.type !== 'BlockStatement'
          ? (argumentPath.get('body') as NodePath<t.Expression>)
          : null;
      const valuePath = lazy ?? (argumentPath as NodePath<t.Expression>);
      const reads: NodePath[] = [];
      if (fieldRead(valuePath)) reads.push(valuePath);
      valuePath.traverse({
        MemberExpression(member) {
          if (fieldRead(member)) reads.push(member);
        },
      });
      if (!reads.length) return;

      const value = copyOf(valuePath.node);
      for (const read of reads) {
        const field = fieldRead(read)!;
        read.replaceWith(generated(literalText(field), read.node));
      }
      if (lazy) argumentPath.replaceWith(valuePath.node);

      let assignment: string;
      if (target.type === 'ArrayPattern') {
        const stateName = (target.elements[0] as t.Identifier).name;
        if (!target.elements[1]) {
          let setterName = `set$${stateName}`;
          while (
            path.scope.hasBinding(setterName) ||
            path.scope.hasGlobal(setterName) ||
            taken.has(setterName)
          ) {
            setterName += '$';
          }
          taken.add(setterName);
          target.elements[1] = locatedAt(
            {type: 'Identifier', name: setterName} as t.Identifier,
            target,
          );
        }
        assignment = `${(target.elements[1] as t.Identifier).name}(0)`;
      } else {
        assignment = `${(target as t.Identifier).name}.current = 0`;
      }
      starts.push({declaration, assignment, value});
      path.skip();
    },
  });

  for (const {declaration, assignment, value} of starts) {
    const effect = generated(
      `useEffect(() => { ${assignment}; }, [])`,
      declaration.node,
    ) as t.CallExpression;
    const arrow = effect.arguments[0] as t.ArrowFunctionExpression;
    const set = (
      (arrow.body as t.BlockStatement).body[0] as t.ExpressionStatement
    ).expression;
    if (set.type === 'CallExpression') {
      set.arguments[0] = value;
    } else {
      (set as t.AssignmentExpression).right = value;
    }
    declaration.insertAfter(
      locatedAt(
        {
          type: 'ExpressionStatement',
          expression: effect,
        } as t.ExpressionStatement,
        declaration.node,
      ),
    );
  }
  traverse.cache.clear();
}

/**
 * Refuses a clearSavedData() call in an app that declares no saved data.
 *
 * @param ast  The parsed app.
 * @param saved  The app's saved data.
 */
function refuseClears(ast: t.File, saved: SavedData | null): void {
  if (saved) return;
  const visit = (node: t.Node): void => {
    if (isCallOf(node, CLEAR_SAVED_DATA)) {
      throw refusal(
        node,
        'AOT: clearSavedData() is called, but the app declares no saved data',
        DECLARATION_HINT + '.',
      );
    }
    childrenOf(node).forEach(visit);
  };
  visit(ast.program);
}

/**
 * Flow A: gives a file's savedData() call each field's type, which the bundle's erased types can't, and in the
 * simulators whether to keep the values in the simulator's own store.
 *
 * @param source  An app file's source.
 * @param findMembers  Finds an interface the file imports.
 * @param simulated  True in the simulators, which have no firmware.
 * @param file  The file's name, which tells savedData() a second declaration in another file from the same one
 *   loaded again.
 *
 * @returns The source with the types added.
 */
export function addSavedDataTypes(
  source: string,
  findMembers: FindMembers = () => null,
  simulated = false,
  file = '',
): string {
  const program = parse(source, {
    sourceType: 'module',
    plugins: ['jsx', 'typescript'],
  }).program;
  const declarations = declarationsOf(program);
  const declared = new Set(declarations.map(({call}) => call));
  const stray = savedCallsIn(program).find(call => !declared.has(call));
  if (stray) {
    throw refusal(
      stray,
      'AOT: savedData() is called outside a module-level const',
      DECLARATION_HINT + '.',
    );
  }
  if (!declarations.length) return source;
  if (declarations.length > 1) {
    throw refusal(
      declarations[1].declarator,
      'AOT: an app declares its saved data once',
      'keep every saved field in one savedData() call.',
    );
  }
  const [{call}] = declarations;
  const fields = fieldsOf(call, program, findMembers);
  const types = Object.fromEntries(
    fields.map(field => [field.name, TYPE_CODES[field.type]]),
  );
  const end = call.arguments[0].end!;
  return (
    source.slice(0, end) +
    `, ${JSON.stringify(types)}, ${simulated}, ${JSON.stringify(file)}` +
    source.slice(end)
  );
}

/**
 * The members of an interface, read from the source of a file that declares it.
 *
 * @param source  The file's source.
 * @param name  The interface's name, as the file exports it.
 *
 * @returns Its members, null when the file doesn't declare it, or a reason it can't be read.
 */
export function savedInterfaceIn(
  source: string,
  name: string,
): t.TSTypeElement[] | string | null {
  return declaredMembers(
    parse(source, {sourceType: 'module', plugins: ['jsx', 'typescript']})
      .program,
    name,
  );
}
