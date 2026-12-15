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

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import type {Program} from '@babel/types';
import type {ScalarState} from './types.mts';
import type {
  IrAnimationCallback,
  IrDepEffect,
  IrEffectFunction,
  IrHandler,
  IrMountEffect,
  IrNativeEventHandler,
  IrOptionalModule,
  IrStaticDecl,
  IrTimerFunction,
} from './ir/functions.mts';
import type {IrPanResponder} from './ir/pan-responder.mts';
import type {IrVectorData} from './ir/vectors.mts';
import type {AlertSite} from './alerts.mts';
import type {
  AnimRecord,
  FunctionNode,
  RefRecord,
  StateRecord,
  StoredCallback,
} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Classes
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Everything the passes lower for one app besides its element tree: the functions, drawings, responders and
 * effects, and the counters that name them. Each pass appends to it as the JSX tree is walked.
 *
 * @class Out
 */
export class Out {
  /** Engine nodes created so far */
  private nodes = 0;
  /** Event handlers, one function each. */
  readonly handlers: IrHandler[] = [];
  /** A useCallback's handler, by component prefix and name, so each is emitted once. */
  readonly emittedCallbacks = new Map<string, string>();
  /** File-scope vector op-tapes and paint tables, and the builders of state-driven drawings. */
  readonly vectors: IrVectorData[] = [];
  /** Numbers the next <Svg> (which names its tapes). */
  svgCount = 0;
  readonly timerFunctions: IrTimerFunction[] = [];
  /** The callbacks stored to be called later, each a function of its own. */
  storedCallbacks: StoredCallback[] = [];
  /** A release build, which leaves the console calls out. */
  release = false;
  /** The states a handler, effect or timer keeps a copy of, to read after setting them. */
  readonly keptStates = new Set<ScalarState>();
  /** useNativeEvent handlers, in the order they lower. */
  readonly nativeEventHandlers: IrNativeEventHandler[] = [];
  /** The optional native modules, by index, each with every method and event the package lists. */
  optionalModules: IrOptionalModule[] = [];
  /** What the build runs last: mount-once effects, and the first run of each dep-driven one. */
  readonly mountEffects: IrMountEffect[] = [];
  /** Animations' on_complete callbacks: completions, completion waits, and chains. */
  readonly animationCallbacks: IrAnimationCallback[] = [];
  /**
   * The owner number of each composition that completion waits belong to, by composition; `isStarted` once a
   * start keeps a run under it, and `hasWaits` once one runs waits of their own.
   */
  readonly animationWaits = new Map<
    string,
    {owner: number; isStarted: boolean; hasWaits: boolean}
  >();
  /** Running-animation entries the groups of several animations take: each group's own, and all it runs. */
  animationGroupEntries = 0;
  /** Numbers the next animation sequence. */
  sequenceCount = 0;
  /** The names of setKeyboardConfig's layouts, in order: what a <TextInput keyboardType> may name. */
  keyboardLayouts: string[] = [];
  /** Image assets the app reaches: asset name → source-relative import path. */
  readonly images = new Map<string, string>();
  /** A dynamic image source was reached, so every imported image has to be baked. */
  bakeAllImages = false;
  /** The sizes text is drawn at, by font family; '' is the built-in font. */
  readonly fontSizes = new Map<string, {sizes: Set<number>; open: boolean}>();
  /** Sizes drawn in a family state picks, which every imported font has to be baked at. */
  readonly anyFontSizes: {sizes: Set<number>; open: boolean} = {
    sizes: new Set(),
    open: false,
  };
  /** Numbers the next inlined component instance (its storage prefix is `c<n>_`). */
  instanceCount = 0;
  /** Each inlined instance's component and the line of its element, by storage prefix. */
  readonly instances = new Map<string, {name: string; line: number}>();
  /** State, refs, and animated values that belong to inlined component instances. */
  readonly childStateRecords: StateRecord[] = [];
  readonly childRefs: RefRecord[] = [];
  readonly childAnimations: AnimRecord[] = [];
  /** Numbers the next effect. */
  effectCount = 0;
  readonly effectFunctions: IrEffectFunction[] = [];
  /** File-scope variables the effects and animation loops need. */
  readonly effectDeclarations: IrStaticDecl[] = [];
  /** Dep-driven effects, which the update re-runs when one of their deps changed. */
  readonly dependencyEffects: IrDepEffect[] = [];
  /** Numbers the next PanResponder. */
  panCount = 0;
  /** Every PanResponder a node spreads, lowered once each. */
  readonly panResponders: IrPanResponder[] = [];
  /** The hidden state naming the alert that is up, in an app that raises one. */
  alertState: ScalarState | null = null;
  /** Every Alert.alert lowered so far, whose dialogs are built under the root last. */
  readonly alertSites: AlertSite[] = [];
  /** The module's function components, by name, for inlining. */
  readonly components: Map<string, FunctionNode>;
  /** The parsed module, for the passes that scan it again. */
  readonly program: Program;

  /**
   * @param components  The module's function components, by name, for inlining.
   * @param program  The parsed module, for the passes that scan it again.
   */
  constructor(components: Map<string, FunctionNode>, program: Program) {
    this.components = components;
    this.program = program;
  }

  /** How many engine nodes have been created. */
  get nodeCount(): number {
    return this.nodes;
  }

  /**
   * Reserves the next engine node.
   *
   * @returns Its number: the node is known as `n<number>`.
   */
  allocateNodeId(): number {
    return this.nodes++;
  }
}
