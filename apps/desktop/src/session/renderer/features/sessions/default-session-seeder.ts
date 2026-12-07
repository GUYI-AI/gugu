import { reaction, runInAction } from 'mobx';
import type { PaneLayoutStore } from '@renderer/features/tabs/pane-layout-store';
import { sessionRegistry } from './stores/session-registry';
import { CHAT_TAB_KINDS } from './view/session-pane-policy';

/**
 * Seeds the one automatic default conversation tab for a fresh task.
 *
 * - Suppressed when restored tab state already existed (`markConsumed(true)`).
 * - Starts once the owning workspace is provisioned: the host mounts the task
 *   (buildSessionFromWorkspace, "builds task providers") while preparing it,
 *   and a conversation talking to the host before that finds it not mounted.
 *   A session this page created starts it at its birth instead (drawn from the
 *   send): its conversation draws only its first message and opens nothing
 *   until the workspace is provisioned (AcpChatStore, creation-before-the-host).
 * - Handles both conversations that already exist at start and conversations
 *   that arrive later, then self-disposes after consuming the default.
 * - Only this task's own conversation tab consumes the default. A page the host
 *   opened first (a task on another computer pushes its App page before the
 *   task's conversation is known here) lands beside the conversation instead of
 *   taking its place.
 */
export class DefaultSessionSeeder {
  private _consumed = false;
  private _enabled = false;
  private _sessionDisposer: () => void;
  private _tabDisposer: () => void;

  constructor(
    private readonly sessionId: string,
    private readonly paneLayout: PaneLayoutStore
  ) {
    // fireImmediately: a seeder made inside the action that also fills this session's conversations (a session this page
    // created, project-sessions-store createSession) takes its first reading after that action, already non-empty — with
    // no change after it, a plain reaction would never seed it.
    this._sessionDisposer = reaction(
      () => sessionRegistry.get(this.sessionId)?.sessions.size ?? 0,
      (size) => {
        if (!this._enabled || size === 0) return;
        this.seed();
        if (this._consumed) this._sessionDisposer();
      },
      { fireImmediately: true }
    );
    this._tabDisposer = reaction(
      () => this.conversationTabId() !== undefined,
      (hasConversation) => {
        if (hasConversation) this._consumed = true;
      }
    );
  }

  /** Call with the return value of paneLayout.hydrate() to suppress seeding when tabs were restored. */
  markConsumed(consumed: boolean): void {
    this._consumed = consumed;
  }

  start(): void {
    if (this._enabled) return;
    this._enabled = true;
    this.seed();
    if (this._consumed) this._sessionDisposer();
  }

  stop(): void {
    this._enabled = false;
  }

  /** Opens this session's chat tab for a fresh view, exactly once. */
  private seed(): void {
    if (!this._enabled || this._consumed) return;
    const sessions = sessionRegistry.get(this.sessionId);
    if (!sessions || sessions.sessions.size === 0) return;

    this._consumed = true;
    if (this.conversationTabId() !== undefined) return;

    const store = sessions.sessions.get(this.sessionId);
    if (!store) return;
    const sessionId = this.sessionId;
    runInAction(() => {
      const shown = this.paneLayout.mainGroup.pane.resolvedActiveTabId;
      const chat = this.paneLayout.open(store.data.runtime === 'acp' ? 'acp-chat' : 'session', { sessionId }, { from: null, intent: 'newTab' });
      // What was already here (an App page the host opened) stays on screen, beside the conversation.
      if (chat && shown) this.paneLayout.pairWith(chat, shown);
    });
  }

  private conversationTabId(): string | undefined {
    for (const { pane } of this.paneLayout.groups) {
      for (const entry of pane.entries.values()) {
        if (CHAT_TAB_KINDS.has(entry.kind) && (entry.state as { sessionId?: string } | undefined)?.sessionId === this.sessionId) return entry.tabId;
      }
    }
    return undefined;
  }

  dispose(): void {
    this.stop();
    this._sessionDisposer();
    this._tabDisposer();
  }
}
