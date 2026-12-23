import type { AppCredentialChooseAsk } from '@shared/extensions/app-credentials';
import {
  askedFrom,
  boxOnPage,
  pageElement,
  performCompose,
  performNavigateTab,
  performOpenAppModal,
  performOpenBrowserTab,
  performOpenSessionFile,
  performOpenSessionFolder,
  performOpenWith,
  performPeek,
  performTaskMessage,
} from './host-action-perform';
import { followLink, openLinkTarget, OpenSuperseded } from '@/lib/guguLinks';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { APP_FILE_SELECTION_METHOD, type FileSelectionAsk } from '@shared/extensions/file-selection';
import { APP_FILE_MENU_METHOD, type AppFileMenuAsk } from '@shared/extensions/app-context-menu';

import { runInAction } from 'mobx';
import type { RendererRpcHandlers } from '@/rpc-renderer/rendererRpc';
import {
  APP_HOST_ACTION_METHOD,
  APP_INSTALL_CONSENT_CLOSE_METHOD,
  APP_INSTALL_CONSENT_METHOD,
  APP_INSTALLED_CHANGED_METHOD,
  APP_LISTED_SESSION_METHOD,
  APP_FOLDER_TERMINAL_OFFER_METHOD,
  APP_MEMBER_FACES_METHOD,
  APP_OPEN_IN_MENU_METHOD,
  APP_REMEMBER_OPEN_IN_METHOD,
  APP_PICK_DISPATCH_TARGET_METHOD,
  APP_CHOOSE_CREDENTIAL_METHOD,
  APP_APPROVE_SCRIPTS_METHOD,
  APP_CHOOSE_DEVICE_METHOD,
  APP_RESOLVE_FOLDER_METHOD,
  APP_ACCOUNT_WORKSPACE_METHOD,
  type AppApproveScriptsAsk,
  type AppChooseDeviceAsk,
  INSTALL_CONSENT_HUMAN_WINDOW_MS,
  type AppHostAction,
  type AppHostActionResult,
  type AppHostActionCommand,
  type AppInstallConsentRequest,
  type AppInstallConsentResult,
} from '@shared/extensions/host-actions';
import { APP_FORWARD_FILES_EVENT } from '@shared/extensions/app-runtime-protocol';
import type { DispatchAsk } from '@shared/extensions/app-dispatch-core';
import { openApp } from './app-dock';
import { fetchInstalledApps, peekInstalledApps, type InstalledApps } from './installed-apps';
import { safeParseExtensionManifest } from '@shared/extensions/manifest';
import { appSurfaceStore } from './app-surface-store';
import { auxWindows } from '@renderer/app/aux-windows';
import { askInShell, closeInShell, installConsentPrompt } from './install-consent';
import { revealSessionpage } from '@/hooks/useSessionpageReveal';
import { closeAppModal, focusAppModalClose } from '@/components/appModal/appModal';
import { groupPageSlot } from '@renderer/features/chats/chat-tabs/chat-panel-item';

/**
 * Performs the actions main has already decided an extension is allowed to take.
 *
 * Nothing here re-checks permission, and nothing here can be reached without
 * having passed main first: identity comes from the surface's session, which
 * only main can read. The renderer's job is the half main cannot do — it owns
 * the tab strip and the conversation. Refs #2374.
 *
 * Every handler throws on failure rather than returning quietly. The bridge
 * turns a throw into a failed call the extension can see, and 「做没做成」是扩展
 * 唯一能据以重试或提示用户的信息。
 */

export function applyAppHostAction(command: AppHostActionCommand): AppHostActionResult | Promise<AppHostActionResult> {
  const { origin, action } = command;
  // A link's or a banner's click has no page behind it: only what names its own target is done for it.
  if (!origin) return runInAction(() => openForClick(action));
  return runInAction(() => perform(origin.sessionId, origin.tabId, action, origin.extensionId, origin.pageId, origin.chatId));
}

function openForClick(action: AppHostAction, fromTab?: string, fromChat?: string | null): AppHostActionResult | Promise<AppHostActionResult> {
  switch (action.kind) {
    case 'openApp':
      return openAppForClick(action);
    case 'openChatFile':
      return openChatFileForClick(action, fromTab, fromChat);
    case 'openLinkTarget':
      // A page's link opens where the page is (`askedFrom`); a banner's or the OS's names its own place.
      if (fromTab === undefined) return openLinkTarget(action.target, action.source);
      return askedFrom(fromTab, fromChat).then(({ from }) => openLinkTarget(action.target, { ...action.source, ...(from ? { from } : {}) }));
    case 'notGivenAt': {
      // The App's page in 「App」 is where a chat is added, one at a time (`changeAppPlaces`).
      const app = peekInstalledApps()?.manifestFor(action.extensionId)?.name ?? action.extensionId;
      toast({
        title: translateSessionMessage('apps.notGivenAt', { app, chat: action.chat.name }),
        tier: 'warning',
        duration: 15_000,
        action: { label: translateSessionMessage('apps.notGivenAtAction'), onClick: () => void followLink({ kind: 'app-detail', extensionId: action.extensionId }) },
      });
      return undefined;
    }
    default:
      throw new Error(`${action.kind} is a page's: no page asked for it`);
  }
}

function openAppForClick(action: Extract<AppHostAction, { kind: 'openApp' }>) {
  if (action.chatId) {
    const chatId = action.chatId;
    const open = (apps: InstalledApps) => openLinkTarget({ kind: 'app', extensionId: action.extensionId, tab: action.tab ?? apps.mainTabOf(action.extensionId)?.kind.slice(action.extensionId.length + 1) ?? '', path: '', query: {}, place: { chat: chatId } });
    const known = peekInstalledApps();
    return known ? open(known) : fetchInstalledApps().then((apps) => runInAction(() => open(apps)));
  }
  const opened = openApp(action.extensionId, action.tab);
  revealSessionpage();
  return opened;
}

type OpenChatFileAction = Extract<AppHostAction, { kind: 'openChatFile' }>;

function presentOpenChatFile(action: Extract<OpenChatFileAction, { onlyIfOpen: string }>, fromTab?: string) {
  return import('@renderer/features/chats/chat-tabs/chat-layouts').then(({ panelTabsOf, showChatTab }) => {
    const tabs = panelTabsOf(action.chatId);
    if (!tabs.some((entry) => entry.shown && !entry.inWindow && groupPageSlot(action.chatId, entry.tabId) === fromTab)) return;
    if (action.intent && action.intent !== 'navigate') return;
    const tab = tabs.find((entry) => !entry.inWindow && groupPageSlot(action.chatId, entry.tabId) === fromTab && entry.item.itemId === action.itemId && entry.item.kind === action.onlyIfOpen);
    if (!tab) return;
    showChatTab(action.chatId, tab.tabId);
    // The body is already there. The original metadata validation starts after presenting it.
    return new Promise<{ chat: string }>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve({ chat: action.chatId }))));
  });
}

function openChatFileForClick(action: OpenChatFileAction, fromTab?: string, fromChat?: string | null) {
  if ('onlyIfOpen' in action) return presentOpenChatFile(action, fromTab);
  // A page's own open: shown where the page is; a chat panel's page has its tab wait beside it, the page's state kept on it for the way back.
  return askedFrom(fromTab, fromChat).then(({ origin, from }) => {
    if (origin && action.viewState) origin.pane.setPageViewState(origin.tabId, action.viewState);
    return openLinkTarget({ kind: 'file', itemId: action.itemId, ...(action.at ? { at: action.at } : {}) }, {
      ...(action.chatId ? { chatId: action.chatId } : {}), ...(action.fileName ? { fileName: action.fileName } : {}),
      ...(action.among ? { among: action.among } : {}), ...(action.origin ? { origin: action.origin } : {}),
      ...(from ? { from } : {}), ...(action.intent ? { intent: action.intent } : {}),
    // Superseded (the person moved on) is no failure; one is told as the host said it (its code, its words).
    }).catch((error: unknown) => { if (!(error instanceof OpenSuperseded)) throw (error as { cause?: unknown }).cause ?? error; });
  });
}

function perform(sessionId: string | null, tabId: string, action: AppHostAction, appId: string, pageId: number | null, chatId: string | null): AppHostActionResult | Promise<AppHostActionResult> {
  // What a page says about itself: a task's tab or a group's slot (sessionId null), kept by page (extensionSurfaceStore.say).
  switch (action.kind) {
    case 'taskMessage':
      return performTaskMessage(sessionId, action);
    case 'navigateTab':
      return performNavigateTab(sessionId, tabId, action, appId);
    case 'leavePage':
      commandRegistry.dispatch(action.command);
      return;
    case 'openAppModal':
      return performOpenAppModal(action, pageId);
    case 'closeAppModal':
      closeAppModal(action.id);
      return;
    case 'focusAppModalClose':
      focusAppModalClose(action.id);
      return;
    case 'setTabTitle':
      appSurfaceStore.say(sessionId, tabId, { title: action.title });
      return;
    case 'setTabBadge':
      appSurfaceStore.say(sessionId, tabId, { badge: action.badge });
      return;
    case 'setTabDirty':
      appSurfaceStore.reportDirty(sessionId, action.tabId, action.dirty, action.webContentsId);
      return;
    case 'reportError':
      appSurfaceStore.say(sessionId, tabId, { error: action.message });
      return;
    case 'newDocument':
      appSurfaceStore.say(sessionId, tabId, { title: null, badge: null, error: null });
      appSurfaceStore.clearDirtyOfPage(sessionId);
      return;
    case 'openBrowserTab':
      return performOpenBrowserTab(sessionId, tabId, pageId, action);
    case 'openFolderTerminal':
      return import('@renderer/features/sessions/terminals/folder-terminal-entry').then(({ openFolderTerminal }) => {
        openFolderTerminal(tabId, { chatId: action.chatId, deviceId: action.deviceId, path: action.path }, action.name);
      });
    case 'compose':
      return performCompose(action);
    default:
      return performPageContentAction(sessionId, tabId, action, pageId, chatId);
  }
}

function performPageContentAction(sessionId: string | null, tabId: string, action: AppHostAction, pageId: number | null, chatId: string | null): AppHostActionResult | Promise<AppHostActionResult> {
  switch (action.kind) {
    // The chat shell takes them (MainLayout: another chat comes up first), as the phone's page gives them.
    case 'showMessage':
      return openLinkTarget({ kind: 'chat', chatId: action.detail.chatId, messageId: action.detail.messageId });
    case 'openWith':
      return performOpenWith(tabId, action, chatId);
    // An App's 「用 X 打开」 on a session's working-copy file: in that session's pane, by the resolver a click there goes
    // through (`openFileInSessionEditor`) — the same for a session on this computer and one on another.
    case 'openSessionFile':
      return performOpenSessionFile(sessionId, tabId, action, pageId);
    case 'openSessionFolder':
      return performOpenSessionFolder(sessionId, tabId, action);
    case 'forwardFiles':
      window.dispatchEvent(new CustomEvent(APP_FORWARD_FILES_EVENT, { detail: action.detail }));
      return;
    // Beside the page that asked, in the slot it is drawn in: that slot draws it (AppPeekSlot). A session already in a
    // block on screen is not drawn twice: that block is looked at instead (one session, one place — ScreenArea).
    case 'peek':
      return performPeek(sessionId, tabId, action);
    case 'openChatFile':
      return openForClick('origin' in action && action.origin ? { ...action, origin: boxOnPage(action.origin, pageId) } : action, tabId, chatId);
    case 'openApp':
    case 'openLinkTarget':
      return openForClick(action, tabId, chatId);
    case 'toast':
      // The host's own toast, as the built-in 「更改已保存」: the text alone.
      toast({ title: action.text });
      return;
  }
}

export const appHostActionHandlers: RendererRpcHandlers = {
  [APP_HOST_ACTION_METHOD]: async (params: unknown) => {
    const opened = await applyAppHostAction(params as AppHostActionCommand);
    return { ok: true, opened };
  },
  /**
   * 已装的集合变了 —— 重新登记 tab,新装的扩展这才在 tab 栏里出现。
   *
   * 动态 import 与 open-session-tab 那处同因:把 register-extension-tabs 的模块图静态拉进
   * 这份 handler,等于把它塞进每一条走 extensions 通道的路径。❌ 别改成顶层 import。
   */
  [APP_INSTALLED_CHANGED_METHOD]: async (): Promise<{ ok: true }> => {
    const { resyncInstalledAppTabs } = await import('./register-app-tabs');
    await resyncInstalledAppTabs();
    return { ok: true };
  },
  [APP_OPEN_IN_MENU_METHOD]: async () => (await import('@renderer/lib/ipc')).rpc.app.openInMenu(),
  [APP_REMEMBER_OPEN_IN_METHOD]: async (app: unknown) => {
    const { isValidOpenInAppId } = await import('@shared/openInApps');
    if (!isValidOpenInAppId(app)) throw new Error('Unknown Open in program');
    await (await import('@renderer/lib/ipc')).rpc.app.rememberOpenIn(app);
  },
  /** Members' faces (`lib/memberFaces.ts`). Imported when asked, as above. */
  [APP_MEMBER_FACES_METHOD]: async (params: unknown): Promise<Record<string, string>> => {
    const people = (params as { people?: unknown } | null)?.people;
    if (!Array.isArray(people)) throw new Error('Invalid member faces request');
    const { memberFaces } = await import('@/lib/memberFaces');
    return memberFaces(people as { id: string; avatar: string | null }[]);
  },
  /**
   * #7158 `gugu.showSession` for a session not on this computer: the project the task list has it under, or null when
   * the list has none. Only an answer — main brings it up the one way a banner's click does. Imported when asked, as above.
   */
  [APP_LISTED_SESSION_METHOD]: async (params: unknown): Promise<string | null> => {
    const { sessionId, deviceId, projectId } = (params ?? {}) as { sessionId?: unknown; deviceId?: unknown; projectId?: unknown };
    if (typeof sessionId !== 'string') throw new Error('Invalid listed session request');
    const { remoteHostsStore } = await import('@renderer/features/remote-hosts/remote-hosts-store');
    const listed = remoteHostsStore.listedProject(sessionId);
    if (listed || typeof deviceId !== 'string') return listed;
    return remoteHostsStore.reachProject(sessionId, deviceId, typeof projectId === 'string' ? projectId : undefined);
  },
  [APP_ACCOUNT_WORKSPACE_METHOD]: async (params: unknown) => {
    const { accountWorkspace } = await import('./account-workspace');
    return accountWorkspace(params);
  },
  [APP_RESOLVE_FOLDER_METHOD]: async (params: unknown) => {
    const { deviceId, path } = (params ?? {}) as { deviceId?: unknown; path?: unknown };
    const [{ thisDeviceId }, { rpcOn }] = await Promise.all([import('@/store/thisDevice'), import('@renderer/lib/ipc')]);
    if (typeof path !== 'string' || typeof deviceId !== 'string' || await thisDeviceId.fetch() !== deviceId) {
      throw new Error('This folder is not on the active account’s computer');
    }
    const workspace = await rpcOn(null).sessionTimeline.resolveFolderWorkspace(path);
    if (await thisDeviceId.fetch() !== deviceId) throw new Error('The account changed while opening the folder');
    return workspace;
  },
  [APP_FOLDER_TERMINAL_OFFER_METHOD]: async (params: unknown) => {
    const deviceId = (params as { deviceId?: unknown } | null)?.deviceId;
    if (deviceId !== null && typeof deviceId !== 'string') throw new Error('Invalid folder terminal offer request');
    const { folderTerminalOffer } = await import('@renderer/features/sessions/terminals/folder-terminal-entry');
    return folderTerminalOffer(deviceId);
  },
  /** `gugu.dispatch` naming no target: the person picks one in the shell's sheet (DispatchSheet). */
  [APP_PICK_DISPATCH_TARGET_METHOD]: async (params: unknown) => {
    const { pickDispatchTarget } = await import('@/lib/dispatchAsk');
    return pickDispatchTarget(params as DispatchAsk);
  },
  /** API 60 Cite or Send pressed on a page's selection menu (file-selection.ts): a draft, or the host's line at that page. */
  [APP_FILE_SELECTION_METHOD]: async (params: unknown) => {
    const ask = params as FileSelectionAsk;
    const guest = pageElement(ask.webContentsId);
    if (!guest) return;
    const { runFileSelection } = await import('../sessions/annotations/file-selection-overlay');
    runFileSelection(guest, auxWindows.layerOf(guest.ownerDocument), ask);
  },
  /** API 68 an App's file menu: the rows the window runs. */
  [APP_FILE_MENU_METHOD]: async (params: unknown) => {
    const { runAppFileMenu } = await import('../sessions/annotations/file-selection-overlay');
    const ask = params as AppFileMenuAsk & { pageId: number; x: number; y: number };
    const guest = ask.action === 'comment-selection' ? pageElement(ask.pageId) : undefined;
    await runAppFileMenu(ask, guest ? { guest, container: auxWindows.layerOf(guest.ownerDocument), x: ask.x, y: ask.y } : undefined);
  },
  /** API 81 `<gugu-device-picker>`: the host's list of computers at the element; answers once it closes. */
  [APP_CHOOSE_DEVICE_METHOD]: async (params: unknown) => {
    const ask = params as AppChooseDeviceAsk;
    const guest = pageElement(ask.webContentsId);
    if (!guest) return;
    const { chooseAppDevice } = await import('./app-device-picker');
    await chooseAppDevice(guest, auxWindows.layerOf(guest.ownerDocument), ask);
  },
  /** API 82 `gugu.approveScripts`: the shell's consent sheet, each script's text under its details; answers the person's yes. */
  [APP_APPROVE_SCRIPTS_METHOD]: async (params: unknown) => {
    const { extensionId, scripts } = params as AppApproveScriptsAsk;
    const name = peekInstalledApps()?.manifestFor(extensionId)?.name ?? extensionId;
    const answer = await askInShell({
      title: translateSessionMessage('apps.scriptsApproveTitle', { name, count: scripts.length }),
      description: translateSessionMessage('apps.scriptsApproveBody', { name }),
      details: { label: translateSessionMessage('apps.consentDetails'), caption: translateSessionMessage('apps.scriptsApproveDetails'),
        lines: scripts.flatMap(({ name: title, script }) => [`# ${title}`, ...script.split('\n')]) },
      confirmLabel: translateSessionMessage('apps.scriptsApproveConfirm'), variant: 'default',
    }, `scripts:${extensionId}:${Date.now()}`, INSTALL_CONSENT_HUMAN_WINDOW_MS);
    return answer?.outcome === 'confirmed';
  },
  /** API 65 `gugu.credentials.choose`: the host's dialog in this window; answers once it closes (main reads the pick). */
  [APP_CHOOSE_CREDENTIAL_METHOD]: async (params: unknown) => {
    const { showModal } = await import('@renderer/lib/modal/modal-provider');
    return new Promise<boolean>((resolve) => showModal('appCredentialModal', {
      ask: params as AppCredentialChooseAsk,
      onSuccess: () => resolve(true),
      onClose: () => resolve(false),
    }));
  },
  [APP_INSTALL_CONSENT_METHOD]: (params: unknown): Promise<AppInstallConsentResult> => {
    if (!params || typeof params !== 'object') throw new Error('Invalid extension consent request');
    const request = params as AppInstallConsentRequest;
    if (typeof request.sourceDir !== 'string' || typeof request.manifestDigest !== 'string') {
      throw new Error('Invalid extension consent request');
    }
    const parsed = safeParseExtensionManifest(request.manifest);
    if (!parsed.ok) throw new Error('Invalid extension consent manifest');

    const requestId = request.requestId ?? `${request.manifestDigest}:${Date.now()}`;
    // The same words and the same sheet as the phone's own installs (install-consent.ts).
    const prompt = installConsentPrompt(request, parsed.manifest);
    const inShell = askInShell(prompt, requestId, INSTALL_CONSENT_HUMAN_WINDOW_MS, request.given, request.requester, request.machine);
    // The shell (MainLayout) draws it on the desktop and the phone alike; there is no second way (D-31: the 「切到任务页再弹」
    // fallback is gone — it switched the person's view, the one thing F6 asked never to do).
    if (!inShell) throw new Error('No consent sheet in this window to ask the person with');
    return inShell;
  },
  /** D-31 The ask was answered on another surface, or ran out: this window's sheet for it goes. */
  [APP_INSTALL_CONSENT_CLOSE_METHOD]: (params: unknown): { ok: true } => {
    const requestId = (params as { requestId?: unknown } | null)?.requestId;
    if (typeof requestId !== 'string') throw new Error('Invalid extension consent close');
    closeInShell(requestId);
    return { ok: true };
  },
};
