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

// The Update Trace view of the debug sidebar: what the last events did, read at a stop. Each event shows the
// handler that ran, the states it set with the old and new value, each update pass and the nodes it changed, and
// each effect. The adapter answers it to its `embedded-react.trace` request, and an entry opens its source line.

import * as vscode from 'vscode';

const DEBUG_TYPE = 'embedded-react';
const VIEW = 'embedded-react.trace';
const TRACE_REQUEST = 'embedded-react.trace';
const REFRESH_COMMAND = 'embedded-react.refreshTrace';
const OPEN_COMMAND = 'embedded-react.openTraceLine';
/** The requests that run the app on, after which the trace is the last stop's. */
const RESUMES = ['continue', 'next', 'stepIn', 'stepOut'];

/** A thing an event did, as the adapter answers it. */
interface TraceEntry {
  kind: string;
  text: string;
  source?: {name: string; path?: string; line: number};
  children?: TraceEntry[];
}

const ICONS: Record<string, string> = {
  event: 'zap',
  handler: 'zap',
  pass: 'sync',
  effect: 'run',
  state: 'symbol-variable',
  node: 'symbol-misc',
  fault: 'error',
  repeat: 'debug-restart',
  note: 'info',
};

class UpdateTrace implements vscode.TreeDataProvider<TraceEntry> {
  private readonly changed = new vscode.EventEmitter<TraceEntry | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  /** The session the trace is read from. */
  private session: vscode.DebugSession | null = null;
  /** Set when the trace must be read again, which waits until the view shows. */
  private outdated = false;
  private events: TraceEntry[] = [];
  /** Counts the reads and the session's end, so an answer a later one made stale is dropped. */
  private generation = 0;
  view: vscode.TreeView<TraceEntry> | null = null;

  /**
   * Reads the trace again from a session, when the view next shows.
   *
   * @param session  The session.
   */
  read(session: vscode.DebugSession): void {
    this.generation++;
    this.session = session;
    this.outdated = true;
    this.changed.fire(undefined);
  }

  /**
   * Says the app runs on, so the trace is the last stop's.
   *
   * @param session  The session that resumed.
   */
  resumed(session: vscode.DebugSession): void {
    if (session.id === this.session?.id && this.view && this.events.length) {
      this.view.message = 'From the last stop.';
    }
  }

  /**
   * Drops the trace of a session that ended.
   *
   * @param session  The session.
   */
  ended(session: vscode.DebugSession): void {
    if (session.id !== this.session?.id) {
      return;
    }
    this.generation++;
    this.session = null;
    this.outdated = false;
    this.show([]);
    this.changed.fire(undefined);
  }

  private show(events: TraceEntry[], message?: string): void {
    this.events = events;
    if (this.view) {
      this.view.message = message;
    }
  }

  private async load(): Promise<void> {
    this.outdated = false;
    const session = this.session;
    if (!session) {
      return;
    }
    const generation = this.generation;
    try {
      const answer = await session.customRequest(TRACE_REQUEST);
      if (generation !== this.generation) {
        return;
      }
      if (answer?.items === null) {
        this.show(
          [],
          'The firmware keeps no trace: build it with ERB_DEBUG_HOOK=1, or give ERB_DEBUG_TRACE_ENTRIES a size.',
        );
      } else {
        const events: TraceEntry[] = answer?.items ?? [];
        this.show(events, events.length ? undefined : 'No events yet.');
      }
    } catch (error) {
      if (generation === this.generation) {
        this.show([], error instanceof Error ? error.message : String(error));
      }
    }
  }

  async getChildren(entry?: TraceEntry): Promise<TraceEntry[]> {
    if (!entry) {
      if (this.outdated) {
        await this.load();
      }
      return this.events;
    }
    return entry.children ?? [];
  }

  getTreeItem(entry: TraceEntry): vscode.TreeItem {
    // The last event is the one that led to the stop, so it opens.
    const last = entry === this.events[this.events.length - 1];
    const item = new vscode.TreeItem(
      entry.text,
      !entry.children?.length
        ? vscode.TreeItemCollapsibleState.None
        : last || entry.kind !== 'event'
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed,
    );
    item.iconPath = new vscode.ThemeIcon(ICONS[entry.kind] ?? 'circle-small');
    if (entry.source) {
      item.description = `${entry.source.name}:${entry.source.line}`;
      item.tooltip = `${entry.text}\n${entry.source.path ?? entry.source.name}:${entry.source.line}`;
      if (entry.source.path) {
        item.command = {
          command: OPEN_COMMAND,
          title: 'Open the Line',
          arguments: [entry],
        };
      }
    }
    return item;
  }
}

/**
 * Opens an entry's source line.
 *
 * @param entry  The entry.
 */
async function openLine(entry: TraceEntry): Promise<void> {
  const source = entry.source;
  if (!source?.path) {
    return;
  }
  const at = new vscode.Position(Math.max(source.line - 1, 0), 0);
  await vscode.window.showTextDocument(vscode.Uri.file(source.path), {
    selection: new vscode.Range(at, at),
    preserveFocus: true,
  });
}

/**
 * Adds the Update Trace view.
 *
 * @param context  The extension's context.
 */
export function registerUpdateTrace(context: vscode.ExtensionContext): void {
  const trace = new UpdateTrace();
  const view = vscode.window.createTreeView(VIEW, {treeDataProvider: trace});
  trace.view = view;
  context.subscriptions.push(
    view,
    vscode.debug.registerDebugAdapterTrackerFactory(DEBUG_TYPE, {
      createDebugAdapterTracker(session) {
        return {
          onDidSendMessage(message) {
            if (message.type === 'event' && message.event === 'stopped') {
              trace.read(session);
            } else if (
              (message.type === 'event' && message.event === 'continued') ||
              (message.type === 'response' &&
                message.success &&
                RESUMES.includes(message.command))
            ) {
              trace.resumed(session);
            }
          },
        };
      },
    }),
    vscode.debug.onDidTerminateDebugSession(session => trace.ended(session)),
    // On a running board the read halts it for a moment.
    vscode.commands.registerCommand(REFRESH_COMMAND, () => {
      const session = vscode.debug.activeDebugSession;
      if (session?.type === DEBUG_TYPE) {
        trace.read(session);
      }
    }),
    vscode.commands.registerCommand(OPEN_COMMAND, openLine),
  );
}
