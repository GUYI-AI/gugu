import { AppActivationFailure, useAppActivation } from './app-activation';
import { AppGuestBinding, type AppGuestTarget } from './app-guest-binding';
import { sessionWorkspace } from '@shared/extensions/app-runtime-protocol';
import { useSessionConversation, useAgentFolderChat } from '@/lib/sessionConversation';
import { useCallback, useMemo, useContext, useEffect, useRef, type RefObject } from 'react';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { rpc } from '@renderer/lib/ipc';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import type { BrowserWebviewElement } from '@renderer/features/browser/browser-webview-types';
import { appSurfaceStore } from './app-surface-store';
import { AppTabToolbar } from './app-tab-toolbar';
import { nativeAppSurfaceMetrics } from './native-app-surface';
import { AppPageView } from './app-page-view';
import { mayBeCovered, watchPageOcclusion } from '../browser/browser-page-occlusion';
import { bindAppPageZoom } from '@/components/preview/file-content-zoom';
import { useNoteAppOpened } from '@/components/appSlot/useNoteAppOpened';
import { useTranslation } from 'react-i18next';
import { LOCAL_HOST, useInstalledApps } from './installed-apps';

/**
 * Renders one extension's surface: a <webview> on the extension's own
 * partition, loading its entry over gugu-ext://.
 *
 * Only a chat's tab in a window of its own draws its page here (GroupTabContent): that window's document never moves.
 * Everywhere else a page lives in the resident layer (app-view-layer) and its slot claims it, because a webview moved in
 * the DOM reloads, and a session's page moves whenever another conversation is shown.
 *
 * Mounting waits for activation. The main process refuses to attach a webview
 * whose session it has not hardened, so mounting first would show an empty
 * frame that reads as a broken extension rather than an unmet precondition.
 * Refs #2374.
 */

export function AppTabPane({
  extensionId: appId,
  tabKind,
  sessionId,
  tabId,
  viewState,
  navigation,
  filePath,
  byHost,
  workspace: fileWorkspace,
  chatId,
  resourceChat,
  itemId,
}: {
  extensionId: string;
  /** `<extensionId>.<tabName>` — which contribution this surface is drawing. */
  tabKind: string;
  /** Null: the pane is in no session yet (the draft panel). */
  sessionId: string | null;
  tabId: string;
  viewState?: Record<string, unknown>;
  navigation?: { canBack: boolean; canForward: boolean; backToConversation?: boolean };
  /**
   * The file this tab was opened for, when it was opened because the extension
   * claimed that file type. Passed to the bind call so the surface can read it
   * from `getContext()` — the host decides which file a claimed tab is showing,
   * never the surface.
   */
  filePath?: string;
  /** `filePath` was opened by the host for an App (`files.openWith`), not by the person or an agent it works for. */
  byHost?: boolean;
  /** G1 With `filePath` and no session: the working copy (a project's folder, on any machine) the file is in (a page opened beside another). */
  workspace?: string;
  /** Drawn for a chat (a chat's tab in a window of its own), and the chat file it was opened for. */
  chatId?: string;
  resourceChat?: string;
  itemId?: string;
}) {
  const { translate } = useSessionMessages();
  // Where it is (`AppWhere`): a chat's tab is in that chat, a session's in the person's private chat with its agent.
  const taskConversation = useSessionConversation(chatId ? null : sessionId);
  const taskFolderChat = useAgentFolderChat(chatId ? null : sessionId);
  // Read when it binds (a ref: the chat list coming in later must not re-attach the webview).
  const conversationRef = useRef<string | null>(null);
  conversationRef.current = chatId ?? taskConversation ?? taskFolderChat;
  const resourceChatRef = useRef(resourceChat);
  resourceChatRef.current = resourceChat ?? taskFolderChat ?? undefined;
  const workspace = appTabWorkspace(sessionId, fileWorkspace, filePath);
  const { surface, failed } = useAppActivation(appId, tabKind);
  useNoteShownApp(appId);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Not looked at while its retained session page is hidden (@@@retained-session-pages).
  const shown = useContext(SurfaceShownContext);
  const webviewRef = useRef<BrowserWebviewElement | null>(null);

  useEffect(
    () => () => {
      appSurfaceStore.setWebContentsId(sessionId, tabId, null);
    },
    [sessionId, tabId]
  );

  const { startLayoutReports, layoutTeardownRef } = useAppLayoutReports(containerRef, webviewRef, shown);

  const guestBinding = useMemo(() => new AppGuestBinding({
    bind: (webContentsId, target) => rpc.extensions.bindSurface({ webContentsId, extensionId: appId, tabKind, ...target }),
    retarget: (webContentsId, target) => rpc.extensions.retargetSurface({ webContentsId, ...target }),
  }), [appId, tabKind]);
  const targetRef = useRef<AppGuestTarget>({ tabId, workspace, conversation: conversationRef.current });
  targetRef.current = { workspace, conversation: conversationRef.current, resourceChat: resourceChatRef.current, tabId, itemId, filePath, ...(byHost ? { byHost } : {}), viewState, navigation };
  // @@@one-guest-many-tabs - Tabs of one kind share this pane and its webview, so another tab is a retarget of the live
  // guest. Nothing the webview's ref depends on may change with the tab: a new ref forgets the guest, and dom-ready, the
  // only thing that hands it back, does not fire again on a page already loaded.
  const slotRef = useRef({ sessionId, tabId });
  slotRef.current = { sessionId, tabId };
  const { aim, attachWebview } = useAppGuestCallbacks(
    appId, guestBinding, startLayoutReports, { webviewRef, layoutTeardownRef, slotRef, targetRef },
  );
  useEffect(() => { void aim().catch((error: unknown) => log.warn('Extension surface binding failed:', error)); }, [aim, sessionId, tabId, chatId, taskConversation, resourceChat, taskFolderChat, filePath, itemId, viewState, navigation?.canBack, navigation?.canForward, navigation?.backToConversation]);

  return (
    <div ref={containerRef} className="h-full w-full" data-app-tab-pane={tabId}>
      {failed ? (
        <AppActivationFailure />
      ) : !surface ? (
        <div className="flex h-full items-center justify-center text-sm text-foreground-muted">
          {translate('apps.preparing')}
        </div>
      ) : (
        <div className="flex h-full w-full flex-col">
          <AppTabToolbar tabKind={tabKind} sessionId={sessionId} tabId={tabId} />
          <AppPageView
            key={`${appId}:${surface.partition}:${surface.entryUrl}`}
            onPage={attachWebview}
            src={surface.entryUrl}
            partition={surface.partition}
            className="min-h-0 flex-1 bg-background"
          />
        </div>
      )}
    </div>
  );
}

/** A chat's tab in a window of its own draws the App here, not in the resident layer: it is opening the App too. */
function useNoteShownApp(appId: string): void {
  const installed = useInstalledApps(LOCAL_HOST);
  const { i18n } = useTranslation();
  const apps = installed.state === 'value' ? installed.value : undefined;
  useNoteAppOpened(apps?.manifestFor(appId), i18n.language, apps?.origins?.[appId]);
}

function appTabWorkspace(sessionId: string | null, fileWorkspace: string | undefined, filePath: string | undefined) {
  return sessionId ? sessionWorkspace(sessionId) : fileWorkspace && filePath ? fileWorkspace : null;
}

function useAppLayoutReports(
  containerRef: RefObject<HTMLDivElement | null>,
  webviewRef: RefObject<BrowserWebviewElement | null>,
  shown: boolean,
) {
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const reportLayoutRef = useRef<(() => void) | null>(null);
  /** Watching for what may come over it (@@@occlusion-watch): only while it is shown. */
  const stopWatchRef = useRef<(() => void) | null>(null);
  const syncWatch = useCallback(() => {
    const report = reportLayoutRef.current;
    const container = containerRef.current;
    if (report && container && shownRef.current) stopWatchRef.current ??= watchPageOcclusion(webviewRef.current ?? container, report);
    else {
      stopWatchRef.current?.();
      stopWatchRef.current = null;
    }
  }, [containerRef, webviewRef]);
  /** Stops the size/visibility reports when the surface goes away. */
  const layoutTeardownRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      layoutTeardownRef.current?.();
      layoutTeardownRef.current = null;
    },
    []
  );

  /**
   * Reports this surface's own box, so an extension can lay itself out for the
   * space it actually has rather than guessing from `window.innerWidth`.
   *
   * Measured from the container, not the guest: the guest's own view of its size
   * is what we are trying to tell it, and asking it would be circular. Reports
   * are deduplicated in main, so a resize drag does not become an event stream.
   */
  const startLayoutReports = useCallback((webContentsId: number) => {
    const container = containerRef.current;
    if (!container) return;
    // The window this pane is drawn in (a pop-out is another document of this renderer).
    const doc = container.ownerDocument;
    // `sample` false: a scroll — re-reported from where the pane is now (main drops an unchanged report), hit-tested at
    // once only if something may cover what is shown of it or have stopped covering it (@@@scroll-look).
    let occluded = false;
    const report = (sample = true) => {
      const element = webviewRef.current ?? container;
      const box = element.getBoundingClientRect();
      const width = Math.round(box.width);
      const height = Math.round(box.height);
      // Collapsed to nothing, or the window is not being shown at all: either way the user is not looking at this surface.
      const visible = shownRef.current && doc.visibilityState === 'visible' && width > 0 && height > 0;
      let metrics = nativeAppSurfaceMetrics(element, container, visible, width, height, sample ? undefined : occluded);
      const shown = metrics.clip;
      if (!sample && metrics.visible && shown
        && mayBeCovered(element, { left: shown.x, top: shown.y, width: shown.width, height: shown.height }, occluded)) {
        metrics = nativeAppSurfaceMetrics(element, container, visible, width, height);
      }
      occluded = metrics.occluded ?? false;
      void rpc.extensions
        .reportLayout({ webContentsId, ...metrics })
        .catch((error: unknown) => {
          log.warn('Failed to report extension surface layout:', error);
        });
    };
    const look = () => report();
    reportLayoutRef.current = look;
    look();
    const observer = new ResizeObserver(look);
    observer.observe(container);
    doc.addEventListener('visibilitychange', look);
    const scrolled = () => report(false);
    doc.addEventListener('scroll', scrolled, true);
    syncWatch();
    layoutTeardownRef.current = () => {
      reportLayoutRef.current = null;
      observer.disconnect();
      syncWatch();
      doc.removeEventListener('visibilitychange', look);
      doc.removeEventListener('scroll', scrolled, true);
    };
  }, [containerRef, webviewRef, syncWatch]);

  // Same box when its page is hidden or shown again, so the observer stays quiet: report the change.
  useEffect(() => {
    syncWatch();
    reportLayoutRef.current?.();
  }, [shown, syncWatch]);

  return { startLayoutReports, layoutTeardownRef };
}

function useAppGuestCallbacks(
  appId: string,
  guestBinding: AppGuestBinding,
  startLayoutReports: (webContentsId: number) => void,
  { webviewRef, layoutTeardownRef, slotRef, targetRef }: {
    webviewRef: RefObject<BrowserWebviewElement | null>;
    layoutTeardownRef: RefObject<(() => void) | null>;
    slotRef: RefObject<{ sessionId: string | null; tabId: string }>;
    targetRef: RefObject<AppGuestTarget>;
  },
) {
  const zoomTeardownRef = useRef<(() => void) | null>(null);
  const aim = useCallback(async () => {
    const result = await guestBinding.aim(targetRef.current);
    if (result && !result.success) log.warn('Extension surface binding refused:', result.error);
    if (result?.success) appSurfaceStore.setWebContentsId(slotRef.current.sessionId, slotRef.current.tabId, result.webContentsId);
    return result;
  }, [guestBinding, slotRef, targetRef]);

  const attachWebview = useCallback(
    (element: BrowserWebviewElement | null) => {
      webviewRef.current = element;
      layoutTeardownRef.current?.();
      layoutTeardownRef.current = null;
      zoomTeardownRef.current?.();
      zoomTeardownRef.current = null;
      appSurfaceStore.setWebContentsId(slotRef.current.sessionId, slotRef.current.tabId, null);
      if (!element) { guestBinding.reset(); return; }
      // The page is zoomed by the host, remembered per App (zoom B).
      if (element.parentElement) zoomTeardownRef.current = bindAppPageZoom(element.parentElement, element, appId);
      element.addEventListener('dom-ready', () => {
        // Bind before the surface can call anything: until main knows which task
        // this webContents is showing, every bridge call is refused. Done on
        // dom-ready because that is the first moment the guest exists and its
        // webContents id can be read.
        //
        // A surface with no working copy still binds (the draft panel, before a
        // task exists): it legitimately owns its own tab and may want its title,
        // theme and language. Only the file verbs fail there, and they fail
        // loudly rather than resolving against some other directory.
        guestBinding.ready(element.getWebContentsId());
        void aim().then((result) => {
          if (result?.success) startLayoutReports(element.getWebContentsId());
        });
      });
    },
    [guestBinding, aim, startLayoutReports, appId, layoutTeardownRef, slotRef, webviewRef]
  );

  return { aim, attachWebview };
}
