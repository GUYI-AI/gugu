import { openFolderInTab } from '@renderer/features/sessions/file-view/file-view-kinds';
import { findSessionAnywhere } from '@renderer/features/sessions/stores/session-selectors';
import { widgetPanes } from '@/components/chat/sentMessageSurface';
import { openWebLink } from '@renderer/lib/open-web-link';
import { composeChatDraft } from '@/lib/composeDraft';
import { rpc } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { desktopIpc } from '@/platform/desktopIpc';
import { EXTENSION_BRIDGE_CHANNEL, type ExtensionBridgeResponse } from '@shared/extensions/bridge-protocol';
import type { AppModalHostAction } from '@shared/extensions/app-modal';
import type { BrowserWebviewElement } from '@renderer/features/browser/browser-webview-types';
import type { WorkspaceViewModel } from '@renderer/features/sessions/stores/workspace-view-model';
import type { AppHostAction, AppHostActionResult } from '@shared/extensions/host-actions';
import { APP_OPEN_WITH_EVENT, boxOnWindow, type ViewBox } from '@shared/extensions/app-runtime-protocol';
import { fetchInstalledApps } from './installed-apps';
import { peekStore } from './peek-store';
import { openFolderProject } from '@renderer/features/sessions/open-folder-project';
import { screenLayout } from '@renderer/app/screen-layout';
import { auxWindows } from '@renderer/app/aux-windows';
import { focusScreenBlock } from '@renderer/app/screen-layout-actions';
import { appState } from '@renderer/lib/stores/app-state';
import { isEmbedVisible } from '@renderer/lib/portal-container';
import { showAppModal } from '@/components/appModal/appModal';

/**
 * The bodies of the host actions a page asks for, one function per action kind; `perform` (host-action-handlers.ts)
 * picks one. Same rules as there: main already allowed the action, and a failure is thrown, never swallowed.
 */

type ActionOf<K extends AppHostAction['kind']> = Extract<AppHostAction, { kind: K }>;
type Performed = AppHostActionResult | Promise<AppHostActionResult>;

/**
 * The task's view, found by scanning the mounted projects.
 *
 * Scanned rather than addressed because an action carries the task it came
 * from, not the project: the surface never knew the project id, and inventing a
 * way to tell it one would hand extensions a fact they have no use for.
 */
function findSessionView(sessionId: string): WorkspaceViewModel | undefined {
  return findSessionAnywhere(sessionId)?.viewModel;
}


/** A page's <webview> (by webContents id), in the main window or a window of its own (aux-window-host.tsx); null if none. */
export function pageElement(webContentsId: number | null): BrowserWebviewElement | null {
  if (webContentsId === null) return null;
  for (const doc of auxWindows.documents()) {
    for (const view of doc.querySelectorAll<BrowserWebviewElement>('webview')) {
      try {
        if (view.getWebContentsId() === webContentsId) return view;
      } catch {
        // Not attached yet: not the page asked about.
      }
    }
  }
  return null;
}

/**
 * A box a page gave in its own coordinates (`openingViewOf`), on the window its <webview> is in; a page with no webview
 * here (the phone's frame, whose host placed it already) gives it on the window. A page not in this window: none.
 */
export function boxOnPage(box: ViewBox, webContentsId: number | null): ViewBox | undefined {
  if (webContentsId === null) return box;
  const view = pageElement(webContentsId);
  return view?.ownerDocument === document ? boxOnWindow(box, view.getBoundingClientRect()) : undefined;
}

/** The document a page is drawn in: what the host draws for it goes there. */
const pageDocument = (webContentsId: number | null): Document => pageElement(webContentsId)?.ownerDocument ?? document;

function requireSessionView(sessionId: string | null): WorkspaceViewModel {
  const view = sessionId === null ? null : findSessionView(sessionId);
  if (!view) throw new Error('This session is no longer open');
  return view;
}

/** The block of the screen a session is drawn in, while that screen is what the person sees; null otherwise. */
function blockOnScreen(sessionId: string): string | null {
  if (!isEmbedVisible() || appState.navigation.currentViewId !== 'session') return null;
  return screenLayout.blockOfSession(sessionId) ?? null;
}

/**
 * Where a page asked from: the conversation it is drawn in (`chatId`, as main knows it — a message's card names its chat
 * there too), and its tab when it is a chat's panel page (`slot`), whose state the way back keeps. Nothing for a page in no chat.
 */
export async function askedFrom(slot: string | undefined, chatId: string | null | undefined) {
  const { chatPageOrigin } = await import('@renderer/features/chats/chat-tabs/chat-layouts');
  const origin = slot ? chatPageOrigin(slot) : null;
  return { origin, from: origin ? { chatId: origin.chatId, tabId: origin.tabId } : chatId ? { chatId } : undefined };
}

export function performTaskMessage(sessionId: string | null, action: ActionOf<'taskMessage'>): Performed {
  const target = sessionId === null ? undefined : findSessionAnywhere(sessionId);
  if (!target || !sessionId) throw new Error('This task is no longer open');
  return rpc.sessions.sendMessage({ projectId: target.projectId, sessionId, clientMessageId: crypto.randomUUID(), text: action.text })
    .then(result => { if (result.status === 'outcome-unknown') throw new Error('Task message delivery is unknown'); });
}

export function performNavigateTab(sessionId: string | null, tabId: string, action: ActionOf<'navigateTab'>, appId: string): Performed {
  if (action.delta !== -1 && action.delta !== 1) throw Object.assign(new Error('Navigation delta must be -1 or 1'), { code: 'invalid' });
  return (async () => {
    let sourceId = tabId;
    let pane = sessionId ? [...(findSessionView(sessionId)?.paneLayout.groups ?? []), ...(findSessionView(sessionId)?.paneLayout.windowPanes.values() ?? [])].find(({ pane }) => pane.entries.has(sourceId))?.pane : undefined;
    if (!sessionId) {
      const { chatPageOrigin } = await import('@renderer/features/chats/chat-tabs/chat-layouts');
      const source = chatPageOrigin(tabId);
      if (source) { sourceId = source.tabId; pane = source.pane; }
    }
    const entry = pane?.entries.get(sourceId);
    const kind = entry?.kind === 'chat-panel' ? (entry.state as { kind?: string })?.kind : entry?.kind;
    if (!kind?.startsWith(`${appId}.`)) return { navigated: false };
    const history = pane?.navigationOf(sourceId);
    const opener = pane?.openerOf(sourceId);
    const conversationBack = action.delta === -1 && !!opener && pane!.registry.has(opener.kind) && pane!.registry.get(opener.kind).conversation === true;
    if (!history?.pages[history.index + action.delta] && !conversationBack) return { navigated: false };
    return { navigated: await pane!.go(sourceId, action.delta) };
  })();
}

export function performOpenAppModal(action: ActionOf<'openAppModal'>, pageId: number | null): Performed {
  let guest: BrowserWebviewElement | null = null;
  // The window the asking page is drawn in: the main window, or a window of its own (aux-window-host.tsx).
  const at = pageDocument(pageId);
  let previous = at.activeElement;
  while (previous?.shadowRoot?.activeElement) previous = previous.shadowRoot.activeElement;
  const control = async (action: AppModalHostAction) => {
    const response = await desktopIpc()!.invoke(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: action }) as ExtensionBridgeResponse;
    if (!response.ok) throw new Error(response.message);
  };
  const dismiss = (error?: string) => control({ type: 'dismiss', id: action.page.id, ...(error ? { error } : {}) });
  const fail = (error: unknown) => dismiss(error instanceof Error ? error.message : String(error));
  const focus = async (edge: 'first' | 'last') => {
    guest?.focus();
    await control({ type: 'focus', id: action.page.id, edge });
  };
  showAppModal({
    id: action.page.id, title: action.page.title, appName: action.page.appName, size: action.page.size,
    url: action.page.entryUrl, partition: action.page.partition,
    opener: previous instanceof at.defaultView!.HTMLElement ? previous as HTMLElement : at.body,
    container: auxWindows.layerOf(at),
    focus, dismiss,
    attach(element) {
      guest = element as BrowserWebviewElement;
      let boundId: number | null = null;
      const report = () => {
        if (boundId !== null) void rpc.extensions.reportLayout({ webContentsId: boundId, visible: true, width: element.clientWidth, height: element.clientHeight }).catch(fail);
      };
      const observer = new ResizeObserver(report);
      observer.observe(element);
      const ready = () => {
        const webContentsId = (element as BrowserWebviewElement).getWebContentsId();
        void control({ type: 'bind', id: action.page.id, webContentsId }).then(() => {
          if (guest !== element) return;
          boundId = webContentsId; report(); return focus('first');
        }).catch((error: unknown) => { if (guest === element) void fail(error); });
      };
      const gone = () => void fail(new Error('The App modal content process exited'));
      const failed = (event: Event) => {
        const failure = event as Event & { errorCode?: number; errorDescription?: string };
        if (failure.errorCode !== -3) void fail(new Error(failure.errorDescription ?? 'The App modal page did not load'));
      };
      element.addEventListener('dom-ready', ready);
      element.addEventListener('render-process-gone', gone);
      element.addEventListener('did-fail-load', failed);
      return () => {
        observer.disconnect();
        element.removeEventListener('dom-ready', ready);
        element.removeEventListener('render-process-gone', gone);
        element.removeEventListener('did-fail-load', failed);
        guest = null;
      };
    },
  });
  return;
}

export function performOpenBrowserTab(sessionId: string | null, tabId: string, pageId: number | null, action: ActionOf<'openBrowserTab'>): Performed {
  const widget = pageElement(pageId)?.closest('[data-widget-page]');
  if (widget) {
    const pane = widgetPanes.get(widget);
    if (!pane) throw new Error('This chat page is no longer open');
    openWebLink(action.url, 'app', pane);
    return;
  }
  if (!sessionId) return import('@renderer/features/chats/chat-tabs/chat-layouts').then(({ chatPageOrigin }) => {
    const source = chatPageOrigin(tabId);
    if (!source) throw new Error('This chat page is no longer open');
    source.pane.open('browser', { initialUrl: action.url }, { from: source.tabId, intent: 'newTab' });
  });
  const view = requireSessionView(sessionId);
  view.showPage(action.url, { reload: false, from: tabId, intent: 'newTab' });
  view.setFocusedRegion('main');
  return;
}

export function performCompose(action: ActionOf<'compose'>): Performed {
  // A chat's: the chat shell takes it (MainLayout: its draft, the chat brought up), as the phone's page gives it.
  if ('detail' in action) {
    // Capture flushes pending typing before the shell appends during bubbling.
    composeChatDraft(action.detail);
    return;
  }
  // A session's: main brought it on screen; its composer takes the text once its conversation is open there.
  const target = action.sessionId;
  return import('./compose-in-session').then(({ composeWhenOpen }) => composeWhenOpen(() => findSessionView(target), action.text));
}

export function performOpenWith(tabId: string, action: ActionOf<'openWith'>, chatId: string | null): Performed {
  if (action.detail.background) return Promise.all([import('@renderer/features/chats/chat-tabs/chat-layouts'), fetchInstalledApps()]).then(([{ updateFileNames }, apps]) => {
    const detail = action.detail;
    updateFileNames([{ id: detail.itemId, filename: detail.name, content_type: detail.file.contentType }], apps.manifests);
  });
  return askedFrom(tabId, chatId).then(({ origin, from: asked }) => {
    const detail = action.detail;
    // Authorized against the file's own chat; the shell shows it where the page asked (`askedIn`, MainLayout).
    if (origin && detail.viewState) origin.pane.setPageViewState(origin.tabId, detail.viewState);
    window.dispatchEvent(new CustomEvent(APP_OPEN_WITH_EVENT, { detail: { ...detail, ...(asked ? { askedIn: asked.chatId } : {}), from: origin?.tabId } }));
  });
}

export function performOpenSessionFile(sessionId: string | null, tabId: string, action: ActionOf<'openSessionFile'>, pageId: number | null): Performed {
  return (async () => {
    if (!action.projectId) throw new Error('This session has no known project');
    const { machineCodec } = await import('@renderer/lib/machine-routing');
    const projectId = action.deviceId ? machineCodec(action.deviceId).inbound(action.projectId) : action.projectId;
    const { prepareSessionPane } = await import('@renderer/features/sessions/session-pane-ready');
    await prepareSessionPane(projectId, action.sessionId);
    if (!findSessionAnywhere(action.sessionId)) throw new Error('This session has no prepared pane');
    const { openFileInSessionEditor } = await import('@renderer/features/sessions/stores/open-file-in-file-editor');
    if (sessionId === action.sessionId && action.viewState) {
      const pane = findSessionView(sessionId)?.paneLayout.groups.find(({ pane }) => pane.entries.has(tabId))?.pane;
      pane?.setPageViewState(tabId, action.viewState);
    }
    const origin = action.origin ? boxOnPage(action.origin, pageId) : undefined;
    await openFileInSessionEditor(projectId, action.sessionId, action.path, { ...(action.app ? { app: action.app } : {}), intent: action.intent, byHost: !action.person, ...(sessionId === action.sessionId ? { from: tabId } : {}), ...(action.among ? { among: action.among } : {}), ...(origin ? { origin } : {}) });
  })();
}

/** A chat file to the program picked in 「打开方式 ›」 (@@@file-openers): its copy in <Downloads>/咕咕/<chat>/, made here. */
export function performOpenChatFileIn(action: ActionOf<'openChatFileIn'>): Performed {
  return (async () => {
    const [{ openFileWith }, { chatDisplayName }] = await Promise.all([import('@renderer/lib/local-file-actions'), import('@/session/renderer/lib/chat/chat-name')]);
    await openFileWith({ attachment: { kind: 'item', itemId: action.itemId }, name: action.name, folder: chatDisplayName(action.chatId) }, action.program);
  })();
}

export function performOpenSessionFolder(sessionId: string | null, tabId: string, action: ActionOf<'openSessionFolder'>): Performed {
  const view = sessionId ? findSessionView(sessionId) : undefined;
  if (!view) throw new Error('This session has no prepared pane');
  openFolderInTab(view.paneLayout, tabId, action.folder);
  return;
}

export function performPeek(sessionId: string | null, tabId: string, action: ActionOf<'peek'>): Performed {
  const { target } = action;
  const block = target.kind === 'session' ? blockOnScreen(target.sessionId) : null;
  if (block) return focusScreenBlock(block);
  if (target.kind !== 'mounted') {
    peekStore.open(sessionId, tabId, target);
    return;
  }
  // A group folder on another machine, named by its path there: opened on that machine as agent creation opens a folder
  // (its engine workspace for that path), then shown as any folder file. Its project's calls go to that machine.
  return (async () => {
    const { projectId, folder } = await openFolderProject(target.deviceId, target.folder);
    machineRegistry.propose(target.deviceId, [projectId, folder.workspaceId]);
    peekStore.open(sessionId, tabId, {
      kind: 'folder', place: target.place, deviceId: target.deviceId, projectId, workspaceId: folder.workspaceId,
      path: target.path, absolutePath: target.absolutePath, name: target.name, ...(target.app ? { app: target.app } : {}),
    });
  })();
}
