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

// The Live State view of the debug sidebar: the app's state as it is now, while the app runs. The view asks the
// adapter for it with the `embedded-react.live` request while it shows, and the adapter sends the state in an
// `embedded-react.state` event each time it has changed.

import * as vscode from 'vscode';

const DEBUG_TYPE = 'embedded-react';
const VIEW = 'embedded-react.state';
const LIVE_REQUEST = 'embedded-react.live';
const STATE_EVENT = 'embedded-react.state';

/** A value, as the adapter sends it. */
interface LiveValue {
  name: string;
  value: string;
  type: string;
  children?: LiveValue[];
}

/** A row of the view: a value, and its path of names from the top. */
interface Row {
  path: string;
  value: LiveValue;
}

class LiveState implements vscode.TreeDataProvider<Row> {
  private readonly changed = new vscode.EventEmitter<Row | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  private session: vscode.DebugSession | null = null;
  private states: LiveValue[] = [];
  view: vscode.TreeView<Row> | null = null;

  /**
   * Takes a session's state.
   *
   * @param session  The session.
   * @param states  The values, or null when no app runs.
   */
  show(session: vscode.DebugSession, states: LiveValue[] | null): void {
    if (session.id !== this.session?.id) {
      return;
    }
    this.states = states ?? [];
    if (this.view) {
      this.view.message = states ? undefined : 'No app is running.';
    }
    this.changed.fire(undefined);
  }

  /**
   * Asks a session for its state while the view shows, and tells it to stop when the view is hidden.
   *
   * @param session  The session, or the one the view reads when left out.
   */
  ask(session: vscode.DebugSession | null = this.session): void {
    if (session?.id !== this.session?.id) {
      // The session the view leaves stops sending its state.
      this.session
        ?.customRequest(LIVE_REQUEST, {state: false})
        .then(undefined, () => {});
      this.states = [];
      if (this.view) {
        this.view.message = undefined;
      }
      this.changed.fire(undefined);
    }
    this.session = session;
    // An older adapter has no such request.
    session
      ?.customRequest(LIVE_REQUEST, {state: this.view?.visible === true})
      .then(
        answer => {
          if (this.view && answer?.live === false) {
            this.view.message =
              'This session does not read the state while the app runs.';
          }
        },
        () => {},
      );
  }

  /**
   * Drops the state of a session that ended.
   *
   * @param session  The session.
   */
  ended(session: vscode.DebugSession): void {
    if (session.id !== this.session?.id) {
      return;
    }
    this.session = null;
    this.states = [];
    if (this.view) {
      this.view.message = undefined;
    }
    this.changed.fire(undefined);
  }

  getChildren(row?: Row): Row[] {
    const values = row ? (row.value.children ?? []) : this.states;
    return values.map(value => ({
      path: row ? `${row.path}\n${value.name}` : value.name,
      value,
    }));
  }

  getTreeItem(row: Row): vscode.TreeItem {
    const {value} = row;
    const item = new vscode.TreeItem(
      value.name,
      value.children?.length
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    // The same id from one read to the next keeps a value open and selected as it changes.
    item.id = row.path;
    item.description = value.value;
    item.tooltip = value.type
      ? `${value.name}: ${value.type} = ${value.value}`
      : `${value.name} ${value.value}`;
    return item;
  }
}

/**
 * Adds the Live State view.
 *
 * @param context  The extension's context.
 */
export function registerLiveState(context: vscode.ExtensionContext): void {
  const state = new LiveState();
  const view = vscode.window.createTreeView(VIEW, {treeDataProvider: state});
  state.view = view;
  const ofType = (session: vscode.DebugSession | undefined) =>
    session?.type === DEBUG_TYPE ? session : null;
  context.subscriptions.push(
    view,
    view.onDidChangeVisibility(() => state.ask()),
    vscode.debug.onDidStartDebugSession(session => {
      if (ofType(session)) {
        state.ask(session);
      }
    }),
    // Another debugger's session takes the view off this one's.
    vscode.debug.onDidChangeActiveDebugSession(session =>
      state.ask(ofType(session)),
    ),
    vscode.debug.onDidReceiveDebugSessionCustomEvent(event => {
      if (event.session.type === DEBUG_TYPE && event.event === STATE_EVENT) {
        state.show(event.session, event.body?.states ?? null);
      }
    }),
    vscode.debug.onDidTerminateDebugSession(session => state.ended(session)),
  );
}
