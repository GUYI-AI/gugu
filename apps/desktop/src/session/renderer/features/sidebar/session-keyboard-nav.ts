import { makeAutoObservable, runInAction } from 'mobx';
import { archiveSessionNow, confirmArchive } from '@renderer/features/sessions/archive-session-flow';
import { focusedSessionId } from '@renderer/features/sessions/pane-selectors';
import { getSessionView } from '@renderer/features/sessions/stores/session-selectors';
import { showModal } from '@renderer/lib/modal/modal-provider';
import { appState } from '@renderer/lib/stores/app-state';
import { openOneListNeighbour } from '@/lib/sidebarChatsBridge';
import type { SidebarNavNode } from './sidebar-store';
import { keyboardSidebarRow } from '@renderer/app/keyboard-regions';
import { withMountedSession } from './with-mounted-session';
import { archiveListedSession, renameListedSession } from '@renderer/features/sessions/listed-session-actions';
import {
  COMPOSER_INPUT_SELECTOR,
  isComposerLayerElement,
  sessionNavigationFocus,
  type SessionNavFocusLayer,
} from './session-navigation-focus';

/** 主区是一个站点(新建任务那一屏、群页、会话)的那几种页面;`home` 和 `new-session` 是同一屏(app/home-view.tsx)。 */
const STATION_VIEWS: ReadonlySet<string> = new Set(['home', 'new-session', 'session']);

/**
 * behavior session-page「键盘导航」 — the controller behind the two focus layers.
 *
 * Keyboard focus is split into a NAV layer (does not accept characters) and the COMPOSER layer.
 * Two layers rather than one is not decoration: if focus always stayed in the composer and the only
 * gate were "is it empty", then stepping onto a conversation that has a saved draft would mount a
 * non-empty composer, the arrows would go dead, and the user would be stuck on that conversation
 * with no keyboard way out.
 */


/** How long the first ⌃X stays armed before the archive silently disarms itself. */
const ARCHIVE_CONFIRM_WINDOW_MS = 3_000;

/** Focus the message box inside `within` (a block's own new-task box); by default the first one on the session page. */
export function focusSessionComposer(within: ParentNode = document): boolean {
  const composer = within.querySelector<HTMLElement>('[data-region="composer"]');
  const input = composer?.querySelector<HTMLElement>(COMPOSER_INPUT_SELECTOR);
  if (!input) return false;
  input.focus();
  return true;
}

class SessionKeyboardNavStore {
  get focusLayer(): SessionNavFocusLayer {
    return sessionNavigationFocus.focusLayer;
  }
  /** Conversation armed for archiving by a first ⌃X, waiting for the confirming second press. */
  pendingArchiveSessionId: string | null = null;

  private _archiveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    makeAutoObservable<this, '_archiveTimer'>(this, { _archiveTimer: false });
  }

  /**
   * The station the highlight sits on. The cursor and "what you are looking at" are the same thing —
   * there is only ever one highlight, and it must not disagree with the main area (owner 2026-10-23: New task stayed lit
   * after the page jumped into a project). #2548 the rows the keyboard walks are the one list's, walked by the chat list
   * itself (⌘↑/⌘↓), so the cursor here is always the view.
   */
  get cursor(): SidebarNavNode | null {
    // 主区在一个不是站点的页面上(会话历史、已安排……):没有哪个站点正被看着,光标也就不在任何一行上 ——
    // 点过「新建任务」再点「会话历史」,❌ 让「新建任务」那一行留着光标的底色(和「会话历史」同时亮)。
    if (!STATION_VIEWS.has(appState.navigation.currentViewId)) return null;
    return this.viewNode;
  }

  /** Where the main area currently is, expressed as a station. */
  get viewNode(): SidebarNavNode | null {
    const nav = appState.navigation;
    const view = nav.currentViewId;
    if (view === 'new-session') return { kind: 'new-session' };
    if (view === 'session') {
      const params = nav.viewParamsStore.session as
        | { projectId?: string; sessionId?: string }
        | undefined;
      const projectId = params?.projectId;
      const pageSessionId = params?.sessionId;
      if (!projectId || !pageSessionId) return null;
      const focusedPane = getSessionView(projectId, pageSessionId)?.paneLayout.focusedPane;
      // The page is that session's until its panes are up: a ↓ that just landed on it highlights it at once.
      const sessionId = (focusedPane ? focusedSessionId(focusedPane) : undefined) ?? pageSessionId;
      return { kind: 'conversation', projectId, sessionId };
    }
    return null;
  }

  get isCursorOnSession(): boolean {
    return this.cursor?.kind === 'conversation';
  }

  setFocusLayer(layer: SessionNavFocusLayer): void {
    sessionNavigationFocus.focusLayer = layer;
  }

  /** Keep the focus-layer fact aligned with the real DOM focus owner. */
  syncFocusFromElement(element: Element): void {
    if (
      element.closest(
        '[data-nav-cursor], [role="treeitem"]',
      )
    ) {
      this.setFocusLayer('nav');
      return;
    }
    if (isComposerLayerElement(element)) this.setFocusLayer('composer');
  }

  /** Click and other pointer paths land here: same cursor, but focus is the caller's business. */
  syncCursorFromPointer(_node: SidebarNavNode): void {
    // The click takes the main area to the row (or the row is already what it shows): the view is the cursor.
    // Pointer activation follows the existing product path: opening a session hands the keyboard
    // to its composer. A later focusin keeps the same fact true if another surface wins the race.
    this.setFocusLayer('composer');
    this.clearPendingArchive();
  }

  /** The agent row the keyboard stands on, else the open agent. */
  get target(): SidebarNavNode | null {
    const { sessionId, projectId } = keyboardSidebarRow()?.dataset ?? {};
    return sessionId && projectId ? { kind: 'conversation', projectId, sessionId } : this.cursor;
  }

  // ---- conversation actions (never act on a project row or the New task entry) ----

  /** Open the shared session rename dialog for the exact conversation under the cursor. */
  startRename(target?: SidebarNavNode): void {
    const node = target ?? this.target;
    if (node?.kind !== 'conversation') return;
    this.clearPendingArchive();
    // 别的机器上还没挂的那一行:先挂上(没连上 / 挂完找不到都当场说),键已经接住。
    renameListedSession(node.projectId, node.sessionId, () =>
      withMountedSession(node.projectId, node.sessionId, (session) =>
        showModal('renameSessionModal', {
          sessionId: node.sessionId,
          currentTitle: session.data.title,
        })
      )
    );
  }

  togglePin(): void {
    const node = this.target;
    if (node?.kind !== 'conversation') return;
    this.clearPendingArchive();
    // Pinning lifts the conversation out of its project subtree into the Pinned section; the cursor
    // is keyed by conversation id, so the highlight follows the row to its new home by itself.
    withMountedSession(node.projectId, node.sessionId, (session, manager) => {
      void manager.setSessionPinned(node.sessionId, session.data.isPinned !== true);
    });
  }

  /**
   * ⌃X. Archiving stops the agent running in that conversation and takes the row out of the list,
   * so the first press only arms it; the second press within the window opens the archive confirmation.
   * Archive, not delete (#6949): the person's side only ever archives, same as the agent's
   * `session_archive`; the undo toast and Session history bring it back.
   */
  pressArchive(): void {
    const node = this.target;
    if (node?.kind !== 'conversation') return;
    if (this.pendingArchiveSessionId === node.sessionId) {
      this.archive();
      return;
    }
    this.armArchive(node.sessionId);
  }

  /** The one archive confirmation for the agent under the keyboard; the palette asks at once, the key on its second press. */
  archive(): void {
    const node = this.target;
    this.clearPendingArchive();
    if (node?.kind === 'conversation') this._archiveCursorSession(node);
  }

  armArchive(sessionId: string): void {
    this.pendingArchiveSessionId = sessionId;
    if (this._archiveTimer) clearTimeout(this._archiveTimer);
    this._archiveTimer = setTimeout(() => {
      runInAction(() => {
        this.pendingArchiveSessionId = null;
        this._archiveTimer = null;
      });
    }, ARCHIVE_CONFIRM_WINDOW_MS);
  }

  clearPendingArchive(): void {
    if (!this.pendingArchiveSessionId) return;
    this.pendingArchiveSessionId = null;
    if (this._archiveTimer) {
      clearTimeout(this._archiveTimer);
      this._archiveTimer = null;
    }
  }

  private _archiveCursorSession(node: SidebarNavNode & { kind: 'conversation' }): void {
    // Then on to the next item of the list the user sees, as the old sidebar did. #2548 that is the one list's next row
    // (the one before it at the end). With no neighbour, the archive completion leaves the current view;
    // a failed archive must not send the person to the empty workspace.
    archiveListedSession(node.projectId, node.sessionId, () => {
      // The second press asks the one archive confirmation (archive-session-flow `confirmArchive`), like every other
      // archive entry: it is the dialog that says whether the agent also leaves its groups and contacts. Scope stays
      // this one session.
      confirmArchive({
        childCount: 0,
        proceed: (_withChildren, removeSocialIdentity) => {
          archiveSessionNow({ sessionId: node.sessionId, withChildren: false, removeSocialIdentity });
          openOneListNeighbour();
        },
      });
    }, { withChildrenChoice: false, then: openOneListNeighbour });
  }
}

export const sessionKeyboardNav = new SessionKeyboardNavStore();
