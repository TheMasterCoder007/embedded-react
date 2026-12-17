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

// What a state that starts from a class instance starts as. An instance is constructed at build time and nothing can
// set its fields before the first render, so each field reads as what it is constructed with, and a getter or a method
// is run here over those. The state's kind still comes from the field's: `level = 70.0` holds fractions, and so does a
// state that starts from it.

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {attemptLowering} from './check.mts';
import {bootCheckpoint, buildValueOf, foldBoot, isContainer} from './boot.mts';
import {
  collectHelpers,
  declaredNames,
  isFn,
  moduleFunctions,
} from './collect.mts';
import {aotError} from './diagnostics.mts';
import {lowerExpr, lowerLocal} from './expressions.mts';
import {constantType, valueLeaves} from './nullable-states.mts';
import {writtenOf} from './picked-values.mts';
import {
  InstanceValue,
  RefusedValue,
  RuntimeLeaf,
  evalStatic,
  foldScope,
  hasBinding,
  holdsRuntime,
  rethrowFoldLimit,
  setBinding,
  withUndefined,
} from './static-eval.mts';
import {switchAsIf} from './switch-cases.mts';
import {stateLocal} from './tagged-records.mts';
import type * as t from '@babel/types';
import type {BootMode, StartReads} from './static-eval.mts';
import type {DeclaredType, Nullish, ValueType} from './nullable-states.mts';
import type {
  Env,
  FunctionNode,
  ItemStruct,
  ListState,
  RecordState,
  Scope,
  StateRecord,
  WrittenValue,
} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** Joins an instance and a field in the name the field is kept under (see classes.mts). */
const FIELD_SEPARATOR = '::';

/** The most statements a starting value may run, past which a loop is taken not to end. */
const MAX_STEPS = 100_000;

/** The array methods a starting value may call, which a list state's setter takes too. */
const ARRAY_METHODS = new Set(['filter', 'slice', 'toSorted']);

/** How to write a starting value the compiler can work out. */
export const START_HINT =
  'start a state from a number, a string, a boolean, or an object or a list of those, worked out from constants, ' +
  "the app's own functions and class instances' fields. Set it from anything else in an effect.";

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** What a component's states can start from. */
export interface StartSource {
  /** The component's props and contexts, and the module it is in. */
  environment: Env;
  /** The component's body, whose consts a start may read. */
  body: t.BlockStatement;
  program: t.Program;
}

/** Where an expression is written: the names it reads. */
interface Place {
  environment: Env;
  /** The component's own body; none in a function of the module, or in the caller a prop was written in. */
  body: t.BlockStatement | null;
  /** Its constants, with each field as what it starts as. */
  scope: Scope;
}

/** A value an expression can give, where it is written. */
interface Leaf {
  node: t.Node;
  place: Place;
  /** The left side of a `??`, which gives no null. */
  isGuarded: boolean;
}

/** How a body's statements end. */
type Ending =
  {kind: 'return'; value: unknown} | {kind: 'break'} | {kind: 'continue'};

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/** A starting value that reads something only the running app knows. */
class StartRefusal extends Error {
  /** What it reads, or null when a function it calls is refused for what it does. */
  readonly what: string | null;
  /** What a function it calls does. */
  readonly does: string;
  /** Nothing in the app declares the name it reads: a global, or a native module. */
  readonly isOutside: boolean;

  /**
   * @param what  What it reads.
   * @param does  What the function it calls does.
   * @param isOutside  Nothing in the app declares the name.
   */
  constructor(what: string | null, does = `reads ${what}`, isOutside = false) {
    super('AOT: a state can only start from what is known at build time');
    this.what = what;
    this.does = does;
    this.isOutside = isOutside;
  }
}

/**
 * The refusal of what a name or a function stands for, said of the name.
 *
 * @param named  The name, as an error says it.
 * @param error  What working it out threw.
 *
 * @returns The refusal, or the error itself when it is another.
 */
const throughName = (named: string, error: unknown): unknown =>
  error instanceof StartRefusal
    ? new StartRefusal(`${named}, which ${error.does}`, error.does)
    : error;

/**
 * Works out what one state starts as.
 */
export class StartingValue {
  readonly #source: StartSource;
  readonly #place: Place;
  /** What each field starts as, by what reads of it fold to where that isn't its name. */
  readonly #held = new Map<unknown, unknown>();
  /** The functions a component's body, or the module on its own, can call. */
  readonly #helpers = new Map<t.Node | null, Map<string, FunctionNode>>();
  /** The environment each place's expressions are typed in, by its own. */
  readonly #typing = new Map<Env, Env>();
  /** The consts and functions being worked out, so one that reads itself ends. */
  readonly #active = new Set<t.Node>();
  #module: Place | null = null;
  #steps = 0;
  #isUsed = false;

  /**
   * @param source  What the component's states can start from.
   * @param scope  The component's compile-time constants.
   */
  constructor(source: StartSource, scope: Scope) {
    this.#source = source;
    const {fields} = source.environment;
    for (const [key, value] of fields?.starting ?? []) {
      const record = fields!.byName.get(key);
      if (record) this.#held.set(record, value);
      const object = fields!.bySetter.get(`${key}=`);
      if (object?.kind === 'record') this.#held.set(object.value, value);
    }
    this.#place = this.#placeOf(source.environment, scope, source.body);
  }

  /** Whether the value came from more than constants. */
  get isUsed(): boolean {
    return this.#isUsed;
  }

  /**
   * Folds the starting value.
   *
   * @param node  The value.
   * @param mode  How a value derived from the panel size folds.
   *
   * @returns What it starts as.
   */
  fold(node: t.Node, mode: BootMode = 'fold'): unknown {
    this.#steps = 0;
    const value = this.#evaluate(node, this.#place, this.#place.scope);
    if (value instanceof InstanceValue) {
      throw new StartRefusal(`instance "${value.display}"`);
    }
    return mode === 'fold' ? foldBoot(value) : value;
  }

  /**
   * What an error thrown by `fold` says of the state.
   *
   * @param error  What it threw.
   * @param state  The state, as the error names it.
   *
   * @returns The error to report, or null when it names nothing the value reads.
   */
  refusalOf(error: unknown, state: string): Error | null {
    if (!(error instanceof StartRefusal)) return null;
    return aotError(`AOT: ${state} can't start from ${error.what}`, START_HINT);
  }

  /**
   * The type the value has when it can be null: the nullish values it can be, and the kind the fields it reads hold.
   *
   * @param node  The value.
   * @param declared  The type the state is declared with.
   *
   * @returns The type.
   */
  typeOf(
    node: t.Node,
    declared: DeclaredType | undefined,
  ): DeclaredType | undefined {
    const nullish = new Set<Nullish>(declared?.nullish);
    let type = declared?.type ?? null;
    for (const leaf of this.#leavesOf(node)) {
      const field = this.#fieldOf(leaf);
      if (field) {
        const kinds = leaf.isGuarded ? [] : (field.presence?.nullish ?? []);
        for (const kind of kinds) nullish.add(kind);
        type ??= typeOfField(field);
        continue;
      }
      let value: unknown;
      try {
        value = buildValueOf(
          this.#evaluate(leaf.node, leaf.place, leaf.place.scope),
        );
      } catch {
        continue; // reads what its function is passed
      }
      if (value == null) {
        if (!leaf.isGuarded) nullish.add(value === null ? 'null' : 'undefined');
      } else {
        type ??= constantType(value);
      }
    }
    return nullish.size ? {type, nullish: [...nullish]} : declared;
  }

  /**
   * The rows of the list field the value is, or is filtered or sorted from.
   *
   * @param node  The value.
   *
   * @returns Its rows' fields, or null when no field gives them.
   */
  rowsOf(node: t.Node): ItemStruct | null {
    for (const leaf of this.#leavesOf(node)) {
      const list = this.#listOf(leaf);
      if (list) {
        return {
          ...list.struct,
          fields: list.struct.fields.map(field => ({...field})),
        };
      }
    }
    return null;
  }

  /**
   * Whether the value, or a field of the object it is, holds fractions though it starts as a whole number.
   *
   * @param node  The value.
   * @param path  The field's dotted path: '' for the value itself.
   *
   * @returns Whether it does.
   */
  holdsFraction(node: t.Node, path = ''): boolean {
    return this.#leavesOf(node).some(leaf => {
      const field = this.#fieldOf(leaf);
      if (field?.kind === 'scalar') return field.slotKind === 'float';
      if (field) return field.fields.get(path)?.slotKind === 'float';
      let read = leaf.node as t.Expression;
      const keys = path ? path.split('.') : [];
      while (keys.length && read.type === 'ObjectExpression') {
        const value = read.properties.find(
          (property): property is t.ObjectProperty =>
            property.type === 'ObjectProperty' &&
            !property.computed &&
            (property.key as t.Identifier).name === keys[0],
        )?.value;
        if (!value) return false;
        read = value as t.Expression;
        keys.shift();
        if (!keys.length) {
          return this.#leavesOf(read, leaf.place).some(inner =>
            this.#isFraction(inner),
          );
        }
      }
      for (const key of keys) {
        read = {
          type: 'MemberExpression',
          object: read,
          property: {type: 'Identifier', name: key},
          computed: false,
        } as t.MemberExpression;
      }
      return this.#isFraction({...leaf, node: read});
    });
  }

  /**
   * Whether an expression is a fraction where the app works it out.
   *
   * @param leaf  The expression.
   *
   * @returns Whether it is.
   */
  #isFraction({node, place}: Leaf): boolean {
    if (node.type === 'NumericLiteral') {
      return /[.eE]/.test(String(node.extra?.raw ?? ''));
    }
    const dropAssumptions = bootCheckpoint();
    try {
      return (
        attemptLowering(() => lowerExpr(node, this.#typingEnvironment(place)))
          .type.kind === 'float'
      );
    } catch {
      return false;
    } finally {
      dropAssumptions();
    }
  }

  /**
   * The environment an expression is typed in, whose lists and loops are kept apart from the app's. The app's own
   * locals are typed once it is lowered, so each is worked out again here.
   *
   * @param place  Where the expression is written.
   *
   * @returns The environment.
   */
  #typingEnvironment({environment, body}: Place): Env {
    const known = this.#typing.get(environment);
    if (known) return known;
    const typing: Env = {
      ...environment,
      constants: {...environment.constants},
      locals: new Map(),
      helpers: this.#helpersOf(body),
      wide: new Map(),
      stores: [],
      constantLists: new Map(),
      derivedLists: new Map(),
      workedValues: new Map(),
      splitLists: new Map(),
    };
    this.#typing.set(environment, typing);

    // An object field's reads are typed once the app is lowered too.
    for (const record of environment.fields?.bySetter.values() ?? []) {
      if (record.kind !== 'record') continue;
      for (const [name, value] of Object.entries(typing.constants)) {
        if (value === record.value) typing.constants[name] = readsOf(record);
      }
    }

    const bind = (name: string, init: t.Node, from: Env): void => {
      try {
        typing.locals.set(
          name,
          attemptLowering(() => lowerLocal(init, from)),
        );
      } catch {
        // Not a value a start can read.
      }
    };
    for (const name of environment.locals.keys()) {
      const written = writtenAs(
        {type: 'Identifier', name} as t.Identifier,
        environment,
      );
      if (!written) continue;
      bind(
        name,
        written.node,
        this.#typingEnvironment(this.#writtenPlace(written.environment)),
      );
    }
    for (const [name, init] of body ? constsOf(body) : []) {
      if (!hasBinding(typing.constants, name)) bind(name, init, typing);
    }
    return typing;
  }

  /**
   * Where an expression is written, with each field as what it starts as.
   *
   * @param environment  Its environment.
   * @param constants  Its constants.
   * @param body  The component's body, when it is written there.
   *
   * @returns The place.
   */
  #placeOf(
    environment: Env,
    constants: Scope,
    body: t.BlockStatement | null,
  ): Place {
    const scope = withUndefined(constants);
    for (const [key, value] of environment.fields?.starting ?? []) {
      setBinding(scope, key, value);
    }
    return {environment, body, scope};
  }

  /**
   * Folds an expression.
   *
   * @param node  The expression.
   * @param place  Where it is written.
   * @param scope  The names it reads: the place's, under the locals of a function being run.
   *
   * @returns Its value, as a boot value when it is derived from the panel size.
   */
  #evaluate(node: t.Node, place: Place, scope: Scope): unknown {
    const reads: StartReads = {
      name: identifier => this.#nameOf(identifier, place),
      held: (value, at) => this.#heldOf(value, at, place),
      call: (call, callScope) => this.#callOf(call, place, callScope),
    };
    return evalStatic(node, scope, 'boot', reads);
  }

  /**
   * What a bound name or a member gives.
   *
   * @param value  What it is bound to.
   * @param node  The name or member.
   * @param place  Where it is read.
   *
   * @returns Its value.
   */
  #heldOf(value: unknown, node: t.Node, place: Place): unknown {
    if (node.type === 'Identifier' && node.name.includes(FIELD_SEPARATOR)) {
      this.#isUsed = true;
    }
    if (!holdsRuntime(value)) return value;
    this.#isUsed = true;
    if (this.#held.has(value)) return this.#held.get(value);
    const written =
      isContainer(value) || value instanceof RefusedValue
        ? null
        : (value as RuntimeLeaf).written;
    const named = this.#described(node, place);
    if (!written) throw new StartRefusal(named);
    return this.#writtenValue(written, named);
  }

  /**
   * What an expression written in the component's caller starts as.
   *
   * @param written  The expression, and the caller's environment.
   * @param named  The name it was passed as, for errors.
   *
   * @returns Its value.
   */
  #writtenValue({node, environment}: WrittenValue, named: string): unknown {
    if (this.#active.has(node)) throw new StartRefusal(named);
    const place = this.#writtenPlace(environment);
    this.#active.add(node);
    try {
      return this.#evaluate(node, place, place.scope);
    } catch (error) {
      throw throughName(named, error);
    } finally {
      this.#active.delete(node);
    }
  }

  /**
   * Where an expression passed to the component was written.
   *
   * @param environment  The environment it was written in.
   *
   * @returns The place.
   */
  #writtenPlace(environment: Env): Place {
    return this.#placeOf(
      environment,
      foldScope(environment, environment.constants),
      null,
    );
  }

  /**
   * What a name that holds no constant starts as.
   *
   * @param node  The name.
   * @param place  Where it is read.
   *
   * @returns Its value.
   */
  #nameOf(node: t.Identifier, place: Place): unknown {
    this.#isUsed = true;
    const {name} = node;
    const {environment, body} = place;
    if (name.includes(FIELD_SEPARATOR)) {
      const field = `field "${name.replaceAll(FIELD_SEPARATOR, '.')}"`;
      throw new StartRefusal(
        `${field}, which holds callbacks`,
        `reads ${field}`,
      );
    }
    const named = this.#described(node, place);

    // A const of the component's own hides a prop, a list or a module const of its name.
    const own = body && constsOf(body).find(([declared]) => declared === name);
    if (own) return this.#constValue(own[1], place, named);
    if (!body || !declaredNames(body.body).includes(name)) {
      const record = environment.state.get(name);
      if (record && this.#held.has(record)) return this.#held.get(record);
      if (!record) {
        const written = writtenAs(node, environment);
        if (written) return this.#writtenValue(written, named);
        const isModules =
          !environment.locals.has(name) &&
          !environment.passed?.has(name) &&
          !environment.nativeModules?.has(name);
        const shared = isModules
          ? constsOf(this.#source.program).find(
              ([declared]) => declared === name,
            )
          : undefined;
        if (shared) {
          return this.#constValue(shared[1], this.#modulePlace(), named);
        }
      }
    }
    throw new StartRefusal(
      named,
      undefined,
      !this.#isDeclared(name, place) ||
        Boolean(environment.nativeModules?.has(name)),
    );
  }

  /**
   * What a const starts as.
   *
   * @param init  What it is set to.
   * @param place  Where it is declared.
   * @param named  The const, for errors.
   *
   * @returns Its value.
   */
  #constValue(init: t.Expression, place: Place, named: string): unknown {
    if (this.#active.has(init)) throw new StartRefusal(named);
    this.#active.add(init);
    try {
      return this.#evaluate(init, place, place.scope);
    } catch (error) {
      rethrowFoldLimit(error);
      if (error instanceof StartRefusal) throw throughName(named, error);
      throw new StartRefusal(named);
    } finally {
      this.#active.delete(init);
    }
  }

  /**
   * Where the module's own functions and consts are written.
   *
   * @returns The place.
   */
  #modulePlace(): Place {
    if (this.#module) return this.#module;
    const {environment} = this.#source;
    this.#module = this.#placeOf(
      {
        ...environment,
        constants: environment.moduleConstants,
        locals: new Map(),
        state: new Map(environment.fields?.byName),
        functionProps: new Map(),
        passed: new Map(),
        refs: new Map(),
        animations: new Map(),
      },
      environment.moduleConstants,
      null,
    );
    return this.#module;
  }

  /**
   * Whether the app declares a name.
   *
   * @param name  The name.
   * @param place  Where it is read.
   *
   * @returns Whether it does.
   */
  #isDeclared(name: string, {environment, body, scope}: Place): boolean {
    return (
      hasBinding(scope, name) ||
      environment.locals.has(name) ||
      environment.state.has(name) ||
      Boolean(environment.passed?.has(name)) ||
      Boolean(body && declaredNames(body.body).includes(name)) ||
      declaredNames(this.#source.program.body).includes(name) ||
      this.#helpersOf(null).has(name)
    );
  }

  /**
   * What a name or a member is called in an error.
   *
   * @param node  The name or member.
   * @param place  Where it is read.
   *
   * @returns The words.
   */
  #described(node: t.Node, {environment, body}: Place): string {
    if (node.type !== 'Identifier') {
      return pathOf(node) ?? 'a value worked out as the app runs';
    }
    const {name} = node;
    if (body && declaredNames(body.body).includes(name)) {
      const hook = hookOf(body, name);
      return hook ? `${hook} "${name}"` : `"${name}"`;
    }
    const passed = environment.passed?.get(name);
    if (passed) return passed;
    return environment.state.has(name) ? `state "${name}"` : `"${name}"`;
  }

  /**
   * What a call gives: one of the app's functions run over constants, or an array's method.
   *
   * @param node  The call.
   * @param place  Where it is written.
   * @param scope  The names it reads.
   *
   * @returns The value.
   */
  #callOf(node: t.CallExpression, place: Place, scope: Scope): unknown {
    this.#isUsed = true;
    const {callee} = node;
    const called = pathOf(callee);
    const text = called ? `${called}()` : 'a call made as the app runs';
    if (callee.type === 'Identifier') {
      const own = this.#functionOf(callee.name, place, scope);
      if (!own) throw new StartRefusal(text);
      return this.#run(
        own.helper,
        methodName(callee.name) ?? `function "${callee.name}"`,
        node.arguments.map(argument => this.#evaluate(argument, place, scope)),
        own.place,
      );
    }
    if (callee.type !== 'MemberExpression' || callee.computed) {
      throw new StartRefusal(text);
    }

    let object: unknown;
    try {
      object = this.#evaluate(callee.object, place, scope);
    } catch (error) {
      if (error instanceof StartRefusal && !error.isOutside) throw error;
      throw new StartRefusal(text);
    }
    const method = (callee.property as t.Identifier).name;
    if (!Array.isArray(object) || !ARRAY_METHODS.has(method)) {
      throw new StartRefusal(text);
    }
    if (method === 'slice') {
      const [start, end] = node.arguments.map(argument =>
        foldBoot(this.#evaluate(argument, place, scope)),
      ) as number[];
      return object.slice(start, end);
    }
    const [callback] = node.arguments;
    if (!callback || !isFn(callback)) throw new StartRefusal(text);
    const apply = (...values: unknown[]): unknown =>
      foldBoot(
        this.#run(
          callback,
          `the function given to ${method}`,
          values.slice(0, callback.params.length),
          place,
          scope,
        ),
      );
    return method === 'filter'
      ? object.filter((item, index) => apply(item, index))
      : [...object].sort((first, second) => Number(apply(first, second)));
  }

  /**
   * The functions a component's body can call.
   *
   * @param body  The body, or null for the module on its own.
   *
   * @returns The functions, by name.
   */
  #helpersOf(body: t.BlockStatement | null): Map<string, FunctionNode> {
    let helpers = this.#helpers.get(body);
    if (!helpers) {
      helpers = collectHelpers(
        body ?? {type: 'BlockStatement', body: [], directives: []},
        this.#source.program,
      );
      this.#helpers.set(body, helpers);
    }
    return helpers;
  }

  /**
   * The function a call names, and where it is written.
   *
   * @param name  The name called.
   * @param place  Where it is called.
   * @param scope  The names the call reads.
   *
   * @returns The function, or null when the name calls none a start can run.
   */
  #functionOf(
    name: string,
    {environment, body}: Place,
    scope: Scope,
  ): {helper: FunctionNode; place: Place} | null {
    if (hasBinding(scope, name)) return null;
    const helper = this.#helpersOf(body).get(name);
    if (!helper) return null;
    if (!moduleFunctions.has(helper)) return {helper, place: this.#place};
    const isHidden =
      (body && declaredNames(body.body).includes(name)) ||
      environment.passed?.has(name) ||
      environment.locals.has(name) ||
      environment.state.has(name);
    return isHidden ? null : {helper, place: this.#modulePlace()};
  }

  /**
   * Runs a function over constants.
   *
   * @param helper  The function.
   * @param named  What it is, for errors.
   * @param values  What it is passed.
   * @param place  Where it is written.
   * @param around  The names around it.
   *
   * @returns What it returns.
   */
  #run(
    helper: FunctionNode,
    named: string,
    values: unknown[],
    place: Place,
    around: Scope = place.scope,
  ): unknown {
    const refuse = (does: string): StartRefusal =>
      new StartRefusal(`${named}, which ${does}`, does);
    if (this.#active.has(helper)) throw refuse('calls itself');
    if (helper.async || helper.generator) {
      throw refuse("doesn't run to its end at once");
    }
    const scope = Object.create(around) as Scope;
    helper.params.forEach((parameter, index) => {
      if (parameter.type !== 'Identifier') {
        throw refuse("takes a parameter that isn't a plain name");
      }
      if (index >= values.length) {
        throw refuse(`isn't passed "${parameter.name}"`);
      }
      setBinding(scope, parameter.name, values[index]);
    });

    this.#active.add(helper);
    try {
      if (helper.body.type !== 'BlockStatement') {
        this.#checkEffect(helper.body);
        return this.#evaluate(helper.body, place, scope);
      }
      const ending = this.#runAll(helper.body.body, place, scope, scope);
      if (ending?.kind !== 'return') {
        throw new StartRefusal(null, 'can end without returning a value');
      }
      return ending.value;
    } catch (error) {
      rethrowFoldLimit(error);
      if (error instanceof StartRefusal) throw throughName(named, error);
      throw refuse('does more than work out a value from constants and fields');
    } finally {
      this.#active.delete(helper);
    }
  }

  /**
   * Refuses an expression that sets a field, which a start can't.
   *
   * @param expression  The expression.
   */
  #checkEffect(expression: t.Node): void {
    if (
      expression.type === 'CallExpression' &&
      expression.extra?.fieldWrite &&
      expression.callee.type === 'Identifier'
    ) {
      const field = expression.callee.name
        .replace(/=$/, '')
        .replaceAll(FIELD_SEPARATOR, '.');
      throw new StartRefusal(null, `sets field "${field}"`);
    }
  }

  /**
   * Runs statements until one leaves them.
   *
   * @param statements  The statements.
   * @param place  Where they are written.
   * @param scope  The names they read, which takes the locals they declare.
   * @param locals  The function's own names, which hold every local it may set.
   *
   * @returns How they ended, or null when they ran to their end.
   */
  #runAll(
    statements: t.Statement[],
    place: Place,
    scope: Scope,
    locals: Scope,
  ): Ending | null {
    for (const statement of statements) {
      const ending = this.#runOne(statement, place, scope, locals);
      if (ending) return ending;
    }
    return null;
  }

  /**
   * Runs a statement.
   *
   * @param statement  The statement.
   * @param place  Where it is written.
   * @param scope  The names it reads.
   * @param locals  The function's own names.
   *
   * @returns How it ended, or null when the next one runs.
   */
  #runOne(
    statement: t.Statement,
    place: Place,
    scope: Scope,
    locals: Scope,
  ): Ending | null {
    if (++this.#steps > MAX_STEPS) {
      throw new StartRefusal(null, 'loops for too long to work out');
    }
    const value = (node: t.Node): unknown => this.#evaluate(node, place, scope);
    const test = (node: t.Node): boolean => Boolean(foldBoot(value(node)));
    const block = (nodes: t.Statement[], around = scope): Ending | null =>
      this.#runAll(nodes, place, Object.create(around) as Scope, locals);
    const loopLeft = (ending: Ending | null): ending is Ending =>
      ending !== null && ending.kind !== 'continue';

    switch (statement.type) {
      case 'EmptyStatement':
        return null;
      case 'BlockStatement':
        return block(statement.body);
      case 'ReturnStatement':
        if (!statement.argument) return {kind: 'return', value: undefined};
        this.#checkEffect(statement.argument);
        return {kind: 'return', value: value(statement.argument)};
      case 'BreakStatement':
      case 'ContinueStatement':
        if (statement.label) break;
        return {
          kind: statement.type === 'BreakStatement' ? 'break' : 'continue',
        };
      case 'VariableDeclaration':
        for (const {id, init} of statement.declarations) {
          if (id.type !== 'Identifier' || statement.kind === 'var') {
            throw new StartRefusal(null, 'declares more than plain locals');
          }
          setBinding(scope, id.name, init ? value(init) : undefined);
        }
        return null;
      case 'IfStatement':
        if (test(statement.test)) return block([statement.consequent]);
        return statement.alternate ? block([statement.alternate]) : null;
      case 'SwitchStatement':
        return block([switchAsIf(statement)]);
      case 'ExpressionStatement':
        this.#checkEffect(statement.expression);
        this.#assign(statement.expression, place, scope, locals);
        return null;
      case 'WhileStatement':
        while (test(statement.test)) {
          const ending = block([statement.body]);
          if (loopLeft(ending)) return ending.kind === 'break' ? null : ending;
          this.#steps++;
        }
        return null;
      case 'ForStatement': {
        const around = Object.create(scope) as Scope;
        const inLoop = (node: t.Node): unknown =>
          this.#evaluate(node, place, around);
        if (statement.init?.type === 'VariableDeclaration') {
          this.#runOne(statement.init, place, around, locals);
        } else if (statement.init) {
          this.#assign(statement.init, place, around, locals);
        }
        while (!statement.test || foldBoot(inLoop(statement.test))) {
          const ending = block([statement.body], around);
          if (loopLeft(ending)) return ending.kind === 'break' ? null : ending;
          if (statement.update) {
            this.#assign(statement.update, place, around, locals);
          }
          if (++this.#steps > MAX_STEPS) {
            throw new StartRefusal(null, 'loops for too long to work out');
          }
        }
        return null;
      }
      case 'ForOfStatement': {
        const rows = value(statement.right);
        const {left} = statement;
        const id =
          left.type === 'VariableDeclaration' ? left.declarations[0].id : null;
        if (!Array.isArray(rows) || id?.type !== 'Identifier') break;
        for (const row of rows) {
          const around = Object.create(scope) as Scope;
          setBinding(around, id.name, row);
          const ending = block([statement.body], around);
          if (loopLeft(ending)) return ending.kind === 'break' ? null : ending;
        }
        return null;
      }
    }
    throw new StartRefusal(
      null,
      'does more than work out a value from constants and fields',
    );
  }

  /**
   * Sets a local: `total += item.price`, `count++`.
   *
   * @param node  The assignment.
   * @param place  Where it is written.
   * @param scope  The names it reads.
   * @param locals  The function's own names.
   */
  #assign(node: t.Node, place: Place, scope: Scope, locals: Scope): void {
    const target =
      node.type === 'AssignmentExpression'
        ? node.left
        : node.type === 'UpdateExpression'
          ? node.argument
          : null;
    if (target?.type !== 'Identifier') {
      throw new StartRefusal(
        null,
        'does more than work out a value from constants and fields',
      );
    }
    let layer = scope;
    while (layer !== locals && !Object.hasOwn(layer, target.name)) {
      layer = Object.getPrototypeOf(layer) as Scope;
    }
    if (!Object.hasOwn(layer, target.name)) {
      throw new StartRefusal(null, `sets "${target.name}"`);
    }
    let next: t.Node;
    if (node.type === 'UpdateExpression') {
      next = {
        type: 'BinaryExpression',
        operator: node.operator === '++' ? '+' : '-',
        left: target,
        right: {type: 'NumericLiteral', value: 1},
      } as t.BinaryExpression;
    } else {
      const {operator, right} = node as t.AssignmentExpression;
      const plain = operator.slice(0, -1);
      next =
        operator === '='
          ? right
          : ({
              type: ['&&', '||', '??'].includes(plain)
                ? 'LogicalExpression'
                : 'BinaryExpression',
              operator: plain,
              left: target,
              right,
            } as t.Expression);
    }
    setBinding(layer, target.name, this.#evaluate(next, place, scope));
  }

  /**
   * The expressions a starting value can be: each side of a choice, what a const or a prop is written as, what a
   * function returns, and the list an array's method is called on.
   *
   * @param node  The value.
   * @param place  Where it is written.
   * @param isGuarded  It is the left side of a `??`.
   * @param seen  The expressions followed already.
   *
   * @returns The expressions.
   */
  #leavesOf(
    node: t.Node,
    place: Place = this.#place,
    isGuarded = false,
    seen: ReadonlySet<t.Node> = new Set(),
  ): Leaf[] {
    const itself: Leaf[] = [{node, place, isGuarded}];
    if (seen.has(node)) return itself;
    const followed = new Set([...seen, node]);
    const follow = (
      next: t.Node,
      at: Place = place,
      guarded: boolean = isGuarded,
    ): Leaf[] => this.#leavesOf(next, at, guarded, followed);

    switch (node.type) {
      case 'ConditionalExpression':
        return [...follow(node.consequent), ...follow(node.alternate)];
      case 'LogicalExpression':
        return [
          ...follow(node.left, place, isGuarded || node.operator !== '&&'),
          ...follow(node.right),
        ];
      case 'ArrayExpression':
        return node.elements.length === 1 &&
          node.elements[0]?.type === 'SpreadElement'
          ? follow(node.elements[0].argument)
          : itself;
      case 'Identifier': {
        if (hasBinding(place.scope, node.name)) return itself;
        const {environment, body} = place;
        const own =
          body && constsOf(body).find(([declared]) => declared === node.name);
        if (own) return follow(own[1]);
        const written = writtenAs(node, environment);
        return written
          ? follow(written.node, this.#writtenPlace(written.environment))
          : itself;
      }
      case 'CallExpression': {
        const {callee} = node;
        if (callee.type === 'MemberExpression') {
          return ARRAY_METHODS.has((callee.property as t.Identifier).name)
            ? follow(callee.object)
            : itself;
        }
        if (callee.type !== 'Identifier') return itself;
        const called = this.#functionOf(callee.name, place, place.scope);
        if (!called) return itself;
        // The call itself types what its body works out from its locals.
        return [
          ...itself,
          ...valueLeaves(called.helper).flatMap(returned =>
            follow(returned, called.place),
          ),
        ];
      }
      case 'MemberExpression':
        return [
          ...itself,
          ...follow(node.object).flatMap(object =>
            object.node === node.object
              ? []
              : [
                  {
                    ...object,
                    node: {
                      ...node,
                      object: object.node,
                    } as t.MemberExpression,
                  },
                ],
          ),
        ];
      default:
        return itself;
    }
  }

  /**
   * The field a value is, when it is a number, a string, a boolean or an object.
   *
   * @param leaf  The value.
   *
   * @returns The field, or null.
   */
  #fieldOf({
    node,
    place,
  }: Leaf): Exclude<StateRecord, ListState> | RecordState | null {
    if (node.type !== 'Identifier') return null;
    const {fields} = this.#source.environment;
    if (node.name.includes(FIELD_SEPARATOR)) {
      const record =
        fields?.byName.get(node.name) ?? fields?.bySetter.get(`${node.name}=`);
      return record && record.kind !== 'list' ? record : null;
    }
    // A prop that was passed an object field folds to it.
    const bound = place.environment.constants[node.name];
    for (const record of fields?.bySetter.values() ?? []) {
      if (record.kind === 'record' && record.value === bound) return record;
    }
    return null;
  }

  /**
   * The list field a value is.
   *
   * @param leaf  The value.
   *
   * @returns The field, or null.
   */
  #listOf({node, place}: Leaf): ListState | null {
    if (node.type !== 'Identifier') return null;
    const record =
      this.#source.environment.fields?.byName.get(node.name) ??
      place.environment.state.get(node.name);
    return record?.kind === 'list' && this.#held.has(record) ? record : null;
  }
}

/**
 * The expression a prop, a context or a caller's const stands for.
 *
 * @param node  The name.
 * @param environment  The environment it is read in.
 *
 * @returns The expression and where it was written, or null when it stands for none.
 */
function writtenAs(node: t.Identifier, environment: Env): WrittenValue | null {
  const bound = environment.constants[node.name];
  return !environment.locals.has(node.name) && bound instanceof RefusedValue
    ? (bound.text ?? null)
    : writtenOf(node, environment);
}

/**
 * An object field as the reads of its slots, each made where it is read.
 *
 * @param record  The field.
 *
 * @returns The object.
 */
function readsOf(record: RecordState): Record<string, unknown> {
  const reads: Record<string, unknown> = {};
  for (const [path, slot] of record.fields) {
    setPath(reads, path, new RuntimeLeaf(() => stateLocal(slot)));
  }
  return reads;
}

/**
 * Sets a value at a dotted path, making the objects on the way.
 *
 * @param object  The object.
 * @param path  The path.
 * @param value  The value.
 */
function setPath(
  object: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const keys = path.split('.');
  let at = object;
  for (const key of keys.slice(0, -1)) {
    at = (at[key] ??= {}) as Record<string, unknown>;
  }
  at[keys.at(-1)!] = value;
}

/**
 * The type a field's slots hold, as a state that starts as null takes it.
 *
 * @param field  The field.
 *
 * @returns The type.
 */
function typeOfField(
  field: Exclude<StateRecord, ListState> | RecordState,
): ValueType {
  if (field.kind === 'scalar') {
    return field.slotKind === 'string'
      ? 'string'
      : field.isBoolean
        ? 'boolean'
        : 'number';
  }
  const type: {[key: string]: ValueType} = {};
  for (const [path, slot] of field.fields) {
    setPath(type, path, typeOfField(slot));
  }
  return type;
}

/**
 * The method a call's function was made from, for errors.
 *
 * @param name  The name called: `service.getMode` for a method, which no function of the app's can be named.
 *
 * @returns The words, or null for a plain function.
 */
const methodName = (name: string): string | null =>
  name.includes('.') ? `"${name}"` : null;

/**
 * A name and the members read from it, as the app writes them: `Date.now`.
 *
 * @param node  The expression.
 *
 * @returns The words, or null for anything else.
 */
function pathOf(node: t.Node): string | null {
  if (node.type === 'Identifier') {
    return node.name.replaceAll(FIELD_SEPARATOR, '.');
  }
  if (node.type !== 'MemberExpression' || node.computed) return null;
  const object = pathOf(node.object);
  return object && `${object}.${(node.property as t.Identifier).name}`;
}

/**
 * The consts declared directly in a body, with what each is set to: not a hook's result, nor a function.
 *
 * @param body  The component's body, or the module.
 *
 * @returns Each name and its value.
 */
function constsOf(
  body: t.BlockStatement | t.Program,
): [string, t.Expression][] {
  return (body.body as t.Statement[]).flatMap(statement => {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement;
    if (
      declaration?.type !== 'VariableDeclaration' ||
      declaration.kind !== 'const'
    ) {
      return [];
    }
    return declaration.declarations.flatMap(
      ({id, init}): [string, t.Expression][] =>
        id.type === 'Identifier' && init && !isFn(init) && !hookNameOf(init)
          ? [[id.name, init]]
          : [],
    );
  });
}

/**
 * The hook an expression calls.
 *
 * @param node  The expression.
 *
 * @returns Its name, or null when it calls none.
 */
const hookNameOf = (node: t.Node | null | undefined): string | null =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'Identifier' &&
  /^use[A-Z]/.test(node.callee.name)
    ? node.callee.name
    : null;

/**
 * What a hook binds a name to, for errors.
 *
 * @param body  The component's body.
 * @param name  The name.
 *
 * @returns `state`, `ref`, or null for anything else.
 */
function hookOf(body: t.BlockStatement, name: string): string | null {
  for (const statement of body.body) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const {id, init} of statement.declarations) {
      const names =
        id.type === 'ArrayPattern'
          ? id.elements.map(element => (element as t.Identifier | null)?.name)
          : [(id as t.Identifier).name];
      if (!names.includes(name)) continue;
      const hook = hookNameOf(init);
      if (hook === 'useRef') return 'ref';
      if (hook === 'useState' || hook === 'useReducer') return 'state';
      if (hook === 'useHostValue') return 'host value';
    }
  }
  return null;
}
