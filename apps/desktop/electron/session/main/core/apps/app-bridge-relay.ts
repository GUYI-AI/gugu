import { setAppBridgeHost, type AppBridgeHost } from '../app-pages/bridge-host';
import { setProjectionViewerOpener, type ProjectionViewerClient } from './projection-viewer-provider';
import { setProjectionRemoteCaller, type ProjectionRemoteCaller } from '../app-pages/projection-remote-viewer';
import type { DispatchAsk, DispatchPicked } from '@shared/extensions/app-dispatch-core';
import {
  APP_HOST_ACTION_METHOD,
  APP_PICK_DISPATCH_TARGET_METHOD,
  APP_CHOOSE_CREDENTIAL_METHOD,
  INSTALLED_NOT_SHOWN_NOTE,
  type AppInstallConsentRequest,
  type AppInstallConsentResult,
  type AppHostAction,
  type AppHostActionResult,
  type AppHostActionCommand,
  type AppHostActionOrigin,
} from '@shared/extensions/host-actions';
/**
 * Carries an allowed action from the bridge to the renderer that draws it.
 *
 * Rides the existing main→renderer command channel rather than one of its own:
 * two push mechanisms drift, and the newer one is the one nobody remembers to
 * maintain. That channel already carries a **result** back, which is why this
 * awaits — an extension that asked to rename its tab and got silence would have
 * no way to tell "done" from "went nowhere". Refs #2374.
 *
 * The channel is **injected by the host**, not imported. This file is bundled
 * into dist-electron/taskpage/emdash-main-bridge.cjs; `electron/ipc-bridge` is
 * bundled into main.js. Importing it from here (`../../../../ipc-bridge`, as
 * this did) does not reach the host's copy — esbuild pulls a SECOND copy into
 * the sessionpage bundle, whose module-level `_window` nothing ever assigns
 * because `setMainWindow` is only called on the host's copy (and is tree-shaken
 * out of this one for having no caller). Every host action therefore rejected
 * with「Renderer not ready」from the day it shipped: setTabTitle, setTabBadge,
 * openBrowserTab, reportError, compose — all five, always. It stayed
 * hidden because the examples swallow that rejection with `.catch(() => {})`,
 * and because the unit test mocked `'../../../../ipc-bridge'` — mocking away
 * the exact boundary that was broken, so the judge stayed green through the
 * whole outage. ❌ 别把宿主模块相对 import 进会话页这一侧。
 */

/** What this relay needs from the host process's own renderer channel. */
export type AppHostWindowChannel = {
  /** Authenticated outer-host media entry; no proof or key crosses into App HTML. */
  openProjectionViewer?: (pageId: number) => Promise<ProjectionViewerClient>;
  /** This computer's device connection to another of the person's machines (Gugu cloud or SSH), for App projections there. */
  callMachine?: ProjectionRemoteCaller['call'];
  invokeRendererExtensions: (
    method: string,
    params: unknown,
    embedderId: number
  ) => Promise<unknown>;
  /** `raise`: brought in front of the person first — only when they are at this computer (D-31, consent-in-session). */
  requestExtensionInstallConsent: (
    request: AppInstallConsentRequest,
    options?: { raise?: boolean }
  ) => Promise<AppInstallConsentResult>;
  /** D-31 That ask was answered on another surface, or ran out: its sheet in this window goes. */
  closeExtensionInstallConsent: (requestId: string) => Promise<void>;
  /** 已装的集合变了,让渲染端重新登记 tab。装完不喊,新 tab 要整页刷新才出现。 */
  notifyInstalledExtensionsChanged: () => Promise<void>;
  /** Members' faces by id (`lib/memberFaces.ts`). */
  drawMemberFaces: (people: readonly { id: string; avatar: string | null }[]) => Promise<Record<string, string>>;
  /** #7158 The project the window's task list has another computer's session under, or null (`remoteHostsStore.listedProject`). */
  listedSession: (sessionId: string, hint?: { deviceId?: string; projectId?: string }) => Promise<string | null>;
  /** An action no page asked for (a link's or a banner's click), done by the window that shows chats and Apps. */
  act: (command: AppHostActionCommand) => Promise<AppHostActionResult>;
  isHostWindowFullScreen: () => boolean;
  onHostWindowFullScreenChange: (listener: () => void) => () => void;
  /**
   * Whether gugu's window is in the foreground, and a subscription for when that
   * moves. Read from the window like `fullscreen`, ❌ 不由渲染层上报 —— 一个真值
   * 两个来源,后写的那个赢。
   */
  isHostWindowFocused: () => boolean;
  onHostWindowFocusChange: (listener: () => void) => () => void;
  /**
   * The language and the light/dark tone gugu is drawn in, and a subscription for when either moves. Read from the
   * host's own records (its locale store, its window tone), ❌ 不由会话页的渲染层上报:those records exist from the
   * first moment of a boot and on a server with no window, while a renderer's report arrives only once it has drawn —
   * and the default this relay used to hold until then was made up ('en' / 'dark').
   */
  hostLocale: () => string;
  hostTone: () => 'light' | 'dark';
  hostThemeColors: () => Readonly<Record<string, string>> | undefined;
  /** The signed-in account's own 咕咕号 (`ExtensionBridgeHost.selfGuguNumber`); its arrival is a presentation change. */
  selfGuguNumber: () => number | null | undefined;
  onHostPresentationChange: (listener: () => void) => () => void;
};

let hostWindow: AppHostWindowChannel | null = null;
let unsubscribeFullScreen: (() => void) | null = null;
let unsubscribeFocus: (() => void) | null = null;
let unsubscribePresentation: (() => void) | null = null;

/**
 * The host hands over its live renderer channel; `null` takes it back.
 *
 * Called as soon as the host loads this module — not after boot — so a boot
 * that fails leaves the channel plainly absent rather than half-wired. The
 * previous subscription is dropped on every call, so re-injecting does not
 * leave an old channel still broadcasting.
 */
export function setAppHostWindowChannel(
  channel: AppHostWindowChannel | null,
  surfaces: { pushAppState(): void; pushContext(): void },
): void {
  unsubscribeFullScreen?.();
  unsubscribeFullScreen = null;
  unsubscribeFocus?.();
  unsubscribeFocus = null;
  unsubscribePresentation?.();
  unsubscribePresentation = null;
  hostWindow = channel;
  setProjectionViewerOpener(channel?.openProjectionViewer);
  setProjectionRemoteCaller(channel?.callMachine ? { call: channel.callMachine } : null);
  if (!channel) return;
  // Fullscreen is read from the window, so nothing else would notice it moved.
  unsubscribeFullScreen = channel.onHostWindowFullScreenChange(() => {
    surfaces.pushContext();
  });
  // Focus lives in the app state, not the context — pushing the context here
  // instead would wake every surface for a fact that is not in the payload.
  unsubscribeFocus = channel.onHostWindowFocusChange(() => {
    surfaces.pushAppState();
  });
  // Open surfaces are told rather than left to ask again: an extension that read its context once would otherwise
  // keep rendering in the previous language.
  unsubscribePresentation = channel.onHostPresentationChange(() => {
    surfaces.pushContext();
  });
}

function requireHostWindow(): AppHostWindowChannel {
  if (!hostWindow) {
    // Loud on purpose: a missing channel breaks every host-facing verb at once,
    // and a plausible-looking default (fullscreen: false) would hide that.
    throw new Error(
      'Extension host window channel was never injected — the host must call setExtensionHostWindowChannel'
    );
  }
  return hostWindow;
}

/** A page no window draws (an App surface of its own): `unavailable`, which the App words for the person itself. */
function notEmbedded(): Error {
  return Object.assign(new Error('This surface is not embedded in a renderer that can act on its behalf'), { code: 'unavailable' });
}

async function deliver(
  origin: AppHostActionOrigin & { embedderId: number | null },
  action: AppHostAction
): Promise<AppHostActionResult> {
  if (origin.embedderId === null) {
    throw notEmbedded();
  }
  const command: AppHostActionCommand = {
    origin: { extensionId: origin.extensionId, sessionId: origin.sessionId, tabId: origin.tabId, pageId: origin.pageId, chatId: origin.chatId },
    action,
  };
  const result = await requireHostWindow().invokeRendererExtensions(
    APP_HOST_ACTION_METHOD,
    command,
    origin.embedderId
  );
  return (result as { opened?: AppHostActionResult }).opened;
}

const appBridgeRelayHost: AppBridgeHost = {
  deliver,
  presentation: () => ({
    locale: requireHostWindow().hostLocale(),
    themeMode: requireHostWindow().hostTone(),
    themeColors: requireHostWindow().hostThemeColors(),
    fullscreen: requireHostWindow().isHostWindowFullScreen(),
    windowFocused: requireHostWindow().isHostWindowFocused(),
  }),
  selfGuguNumber: () => requireHostWindow().selfGuguNumber(),
};

export function requestAppInstallConsent(
  request: AppInstallConsentRequest,
  options?: { raise?: boolean }
): Promise<AppInstallConsentResult> {
  return Promise.resolve().then(() => requireHostWindow().requestExtensionInstallConsent(request, options));
}

export function closeAppInstallConsent(requestId: string): Promise<void> {
  return Promise.resolve().then(() => requireHostWindow().closeExtensionInstallConsent(requestId));
}

/**
 * 告诉渲染端「已装的集合变了」。
 *
 * 登记 tab 只发生在会话页挂载 / 从设置里装 / open_in_tab 撞到未知 tab 这三处 —— agent 自己装完
 * 一处都不经过,所以必须在这里补一声,否则新 tab 要整页刷新才出现(owner 实测 #4135)。
 */
function notifyInstalledAppsChanged(): Promise<void> {
  return Promise.resolve().then(() => requireHostWindow().notifyInstalledExtensionsChanged());
}

/** What a link's or a banner's click opens in the window: the App in a chat's panel or on its own page, a chat's file. */
export function actInWindow(action: AppHostAction): Promise<AppHostActionResult> {
  return Promise.resolve().then(() => requireHostWindow().act({ origin: null, action }));
}

/**
 * What this window answers its own account process (server/window-calls.ts, design §16.3): the same channel's verbs the
 * account process would call here if the sessions ran in this window.
 */
export function answerWindowCall(method: string, params: unknown): Promise<unknown> {
  return Promise.resolve().then((): Promise<unknown> => {
    const window = requireHostWindow();
    if (method === 'appMemberFaces') return window.drawMemberFaces(params as Parameters<typeof window.drawMemberFaces>[0]);
    if (method === 'appListChanged') return window.notifyInstalledExtensionsChanged();
    if (method === 'appInstallConsent') {
      const { request, options } = params as { request: AppInstallConsentRequest; options?: { raise?: boolean } };
      return window.requestExtensionInstallConsent(request, options);
    }
    if (method === 'appInstallConsentClose') return window.closeExtensionInstallConsent((params as { requestId: string }).requestId);
    if (method === 'appRenderer') {
      const request = params as { embedderId: number; method: string; params: unknown };
      if (![APP_PICK_DISPATCH_TARGET_METHOD, APP_CHOOSE_CREDENTIAL_METHOD, APP_HOST_ACTION_METHOD].includes(request.method)) {
        throw new Error('Unknown App renderer command');
      }
      return window.invokeRendererExtensions(request.method, request.params, request.embedderId);
    }
    if (method === 'act') return window.act(params as AppHostActionCommand);
    if (method === 'listedSession') {
      const { sessionId, hint } = params as { sessionId: string; hint?: { deviceId?: string; projectId?: string } };
      return window.listedSession(sessionId, hint);
    }
    throw Object.assign(new Error(`This window answers no ${method}`), { code: 'unknown_method' });
  });
}

/** Members' faces, asked of the window (`lib/memberFaces.ts`). */
export function drawMemberFaces(people: readonly { id: string; avatar: string | null }[]): Promise<Record<string, string>> {
  return Promise.resolve().then(() => requireHostWindow().drawMemberFaces(people));
}

/** The project the task list has another computer's session under, or null, asked of the window (`gugu.showSession`). */
export function listedSessionProject(sessionId: string, hint?: { deviceId?: string; projectId?: string }): Promise<string | null> {
  return Promise.resolve().then(() => requireHostWindow().listedSession(sessionId, hint));
}

/** `gugu.dispatch` naming no target: the window that draws the page lets the person pick one (null: they cancelled). */
export function pickDispatchTarget(embedderId: number | null, ask: DispatchAsk): Promise<DispatchPicked> {
  if (embedderId === null) return Promise.reject(notEmbedded());
  return Promise.resolve().then(() => requireHostWindow().invokeRendererExtensions(APP_PICK_DISPATCH_TARGET_METHOD, ask, embedderId) as Promise<DispatchPicked>);
}

/** #50 One question to the window that draws a page (host-actions.ts), answered by its handler there. */
export function invokeInEmbedder(embedderId: number | null, method: string, params: unknown): Promise<unknown> {
  if (embedderId === null) return Promise.reject(notEmbedded());
  return Promise.resolve().then(() => requireHostWindow().invokeRendererExtensions(method, params, embedderId));
}

/** How long an install waits for the window to take the new set in before answering anyway (摩擦单 F52). */
const INSTALLED_CHANGED_WAIT_MS = 1500;

/**
 * The install has happened; this tells the window, and says whether it took it in: `shown` when it confirmed within
 * a moment, `pending` when it has not answered yet (the notice keeps going), `failed` when it could not be told.
 * Never throws. L5 S2 (F52): a stuck window's `IPC timeout: extensions:cmd/extensions.installedChanged` came back as
 * the install failing, while the App was installed — a side effect that happened must never answer as an error.
 */
export function announceInstalledChanged(
  notify: () => Promise<void> = notifyInstalledAppsChanged,
  refreshed = true,
): Promise<'shown' | 'pending' | 'failed'> {
  const told = notify().then(
    () => 'shown' as const,
    () => 'failed' as const,
  );
  // Still notify the list of the installed bundle when a page failed to refresh.
  if (!refreshed) return Promise.resolve('failed');
  const waited = new Promise<'pending'>((resolve) => {
    setTimeout(() => resolve('pending'), INSTALLED_CHANGED_WAIT_MS).unref();
  });
  return Promise.race([told, waited]);
}

/**
 * What an install's answer adds when the window did not take it in: the sentence first in `next`, and the mark the MCP
 * host keeps it by when it rewrites `next` for a group App.
 */
export function windowNoteOf(shown: 'shown' | 'pending' | 'failed'): { window: 'not-confirmed'; note: string } | null {
  return shown === 'shown' ? null : { window: 'not-confirmed', note: INSTALLED_NOT_SHOWN_NOTE };
}

export function installAppBridgeRelay(): void {
  setAppBridgeHost(appBridgeRelayHost);
}
