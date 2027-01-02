import { observer } from 'mobx-react-lite';
import { reaction } from 'mobx';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { auxPagesLayerOf, readAuxLayers, subscribeAuxLayers } from '@renderer/app/aux-layers';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import type { BrowserWebviewElement } from '@renderer/features/browser/browser-webview-types';
import { appSurfaceStore } from './app-surface-store';
import { appViewStore, type AppViewClaim } from './app-view-store';
import { sessionWorkspace } from '@shared/extensions/app-runtime-protocol';
import { EXTENSION_WIDGET_READY_API_VERSION } from '@shared/extensions/bridge-protocol';
import { LOCAL_HOST, peekInstalledAppsTracked, useInstalledApps } from './installed-apps';
import { AppAgentStage } from './app-agent-stage';
import { AppActivationFailure, useAppActivation } from './app-activation';
import { AppSettingsPage } from './app-settings-page';
import { AppGuestBinding, type AppGuestTarget } from './app-guest-binding';
import { AppPageView } from './app-page-view';
import { nativeAppSurfaceMetrics } from './native-app-surface';
import { mayBeCovered, watchPageOcclusion } from '../browser/browser-page-occlusion';
import { pageCorners } from './page-corners';
import { ancestorsOf, followBox } from '@renderer/lib/layout/follow-box';
import { tabFullscreen } from '@renderer/features/tabs/tab-fullscreen';
import { bindAppPageZoom } from '@/components/preview/file-content-zoom';
import { useNoteAppOpened } from '@/components/appSlot/useNoteAppOpened';
import { clippedElementBox, elementBox, isElementVisible, type ElementBox as Box } from '@/lib/elementVisibility';
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge';
import { useTheme } from '@/store/theme';
import { widgetSnapshotWebP, widgetSnapshots, widgetWidthBucket } from '@/lib/messages/widgetSnapshots';
import { widgetSnapshot, widgetSnapshotDataUrl } from '../../../../lib/messages/widgetSnapshot';
import { PageLoading } from '@/lib/loading/PageLoading';
import { isDom } from '@shared/dom-realm';

/**
 * 常驻扩展的页都住在这一层:每个 App 在每个地方(一个群、一个任务)一张,一生不换地方(摩擦单 F48,
 * extension-view-store)。
 *
 * 挂在会话页的根上(App.tsx),不挂在 Workspace 里:聊天页打开「新建 Agent」时会话页切到
 * composer 视图,Workspace 整棵卸载,挂在它里面的页会跟着销毁(L3 第 3 步;报告 5 §1.5)。
 * 落点不止会话格:dock、群右栏也向同一张页认领(extension-view-store 的认领栈)。
 *
 * 网页换父节点会重载:页常驻在会话树外,只跟随当前认领槽摆位、换使用者(behavior tab-extensions)。
 * 根测量容器不建堆叠上下文:每张 guest 与 divider/pane 都读 tokens.css 的同一层级表。
 * 一格都没在屏上时页藏起来但活着(后台那份状态本来也不靠它),因为下一次它要**立刻**出现,
 * 而不是再准备一次。但它只在**第一次有格要它**时才建(从入口打开、以后的 dock):
 * ❌ 装好就起一张谁也没要的隐藏页(摩擦单 F3)。
 *
 * 文件页按地方与文件各一张,同样常驻,一生不换文件。
 *
 * @@@page-window - 页画在认领它那一格所在的窗口里:单独成窗的窗各有一层(aux-layers `pages`),和主窗这层一样。
 * 页按主窗的坐标摆不到另一扇窗里,网页也不能挪窗不重载:那一格在另一扇窗里时,页在那扇窗的层里重建一次,之后留在那里
 * (那扇窗里切走再切回不重载);那扇窗关了,页回到主窗这层。
 */
export const AppViewLayer = observer(function AppViewLayer() {
  // Who is signed in, from the shell's bridge: this page is a React root of its own, outside AuthContext.
  const identity = readSelfIdentityBridge();
  const accountId = useSyncExternalStore((listener) => identity?.subscribe(listener) ?? (() => {}), () => identity?.getSnapshot()?.userId ?? null);
  // Widget pictures belong to the account that saw them (a message's widget page lives in its bubble, not here).
  useLayoutEffect(() => {
    void widgetSnapshots.setAccount(accountId).catch(error => log.warn('Widget pictures could not be cleared:', error));
  }, [accountId]);
  const layerRef = useRef<HTMLDivElement | null>(null);
  // Pop-outs opening and closing: a page whose window closed comes back here (@@@page-window).
  useSyncExternalStore(subscribeAuxLayers, readAuxLayers);
  /** The window each page is drawn in now, kept while its slot is claimed and released inside that window. */
  const homes = useRef(new Map<string, Document>()).current;
  const layerRefs = useRef(new WeakMap<HTMLElement, React.RefObject<HTMLDivElement | null>>()).current;
  // Switched off or removed: its shared page goes, and switched on again it waits to be wanted.
  useEffect(
    () =>
      reaction(
        () => peekInstalledAppsTracked()?.residentTabContributions.map((contribution) => contribution.kind) ?? null,
        (now, before) => {
          if (now && before) for (const kind of before) if (!now.includes(kind)) appViewStore.forgetOpened(kind);
        }
      ),
    []
  );
  const installed = useInstalledApps(LOCAL_HOST);
  if (installed.state !== 'value') return <div ref={layerRef} data-slot="extension-view-layer" className="pointer-events-none absolute inset-0" />;
  const contributions = installed.value.residentTabContributions;
  const enabled = new Map<string, (typeof contributions)[number]>(
    contributions.map((contribution) => [contribution.kind, contribution])
  );
  return (
    <div
      ref={layerRef}
      data-slot="extension-view-layer"
      className="pointer-events-none absolute inset-0"
    >
      <AppAgentStage />
      {[...appViewStore.residentPages.values()].map((page) => {
        const contribution = enabled.get(page.kind);
        if (!contribution) return null;
        const claimed = appViewStore.claims.get(page.key)?.element.ownerDocument;
        const kept = homes.get(page.key);
        const home = claimed && (claimed === document || auxPagesLayerOf(claimed)) ? claimed
          : kept && kept !== document && auxPagesLayerOf(kept) ? kept : document;
        homes.set(page.key, home);
        const pages = home === document ? null : auxPagesLayerOf(home);
        // A rebuild (appViewStore.reload) is a new key: a new webview, loaded from the start. So is another window.
        const key = `${page.key}\u0000${appViewStore.builds.get(page.key) ?? 0}`;
        if (!pages) return <AppPage key={key} kind={page.kind} extensionId={contribution.extensionId} layerRef={layerRef} pageKey={page.key} itemId={page.itemId} managed={contribution.hostSettings} />;
        let pagesRef = layerRefs.get(pages);
        if (!pagesRef) layerRefs.set(pages, (pagesRef = { current: pages as HTMLDivElement }));
        return createPortal(
          <AppPage kind={page.kind} extensionId={contribution.extensionId} layerRef={pagesRef} pageKey={page.key} itemId={page.itemId} managed={contribution.hostSettings} />,
          pages,
          key
        );
      })}
    </div>
  );
});

/** A slot placed by following within this long is still moving. */
const MOVING_MS = 100;
const PAINT_FALLBACK_MS = 3_000;
const WIDGET_READY_TIMEOUT_MS = 10_000;
const LOADED_WIDGET_DELAY_MS = 500;

function releaseHiddenFocus(box: HTMLElement, claim?: AppViewClaim): void {
  const focused = box.ownerDocument.activeElement;
  if (!isDom(focused, 'HTMLElement') || !box.contains(focused)) return;
  // A resident guest is outside its pane and can retain native focus after
  // DOM blur. Use the existing window host-focus route, then its pane context.
  void rpc.browser.focusHost(box.ownerDocument.defaultView?.name ?? '')
    .catch((error: unknown) => log.warn('Failed to return extension focus to its host:', error));
  focused.blur();
  claim?.focusContent?.();
}

/**
 * 认领方的一格在屏上占的框,以及它**实际露出来**的那部分。
 *
 * 两个框都要:面板收起时是把宽度压到 0 再 overflow-hidden,里面那一格的布局框还是 320 宽 ——
 * 只看它自己的框,页会画在一个早已被裁掉的位置上。所以沿祖先把每一层 overflow 不是 visible
 * 的框都交一遍,得到真正可见的区域;页按露出的区域裁,内容按整格的框摆,不变形。
 * fixed 全屏格是裁剪边界:格外原分栏的 overflow 不再裁它,格内与根层的裁剪仍然有效。
 * 两边都按视口量,再换算到本层坐标,祖先有 transform 也不歪。
 */
function boxOf(element: HTMLElement, layer: HTMLElement): { full: Box; clip: Box; origin: Box; opacity: number } {
  const l = elementBox(layer);
  const { full, clip, opacity } = clippedElementBox(element, l);
  const toLayer = (b: Box): Box => ({
    left: Math.round(b.left - l.left),
    top: Math.round(b.top - l.top),
    width: Math.round(b.width),
    height: Math.round(b.height),
  });
  return { full: toLayer(full), clip: toLayer(clip), origin: l, opacity };
}


/**
 * One App page in the layer, for one place and optionally one file. It follows whichever slot claims it now.
 */
export const AppPage = observer(function AppPage({
  kind,
  extensionId: appId,
  layerRef: residentLayerRef,
  pageKey,
  itemId,
  managed = false,
  inline,
  accountId,
  onPainted,
}: {
  kind: string;
  extensionId: string;
  layerRef?: React.RefObject<HTMLDivElement | null>;
  pageKey?: string;
  itemId?: string;
  /** Host settings page: no App HTML or webview. */
  managed?: boolean;
  /**
   * A message's widget: its page lives in the bubble's own box, in the document flow, so the list scrolls and clips it
   * with the bubble in the same compositor frame. It is destroyed with that box (its row leaving the list); the bubble's
   * snapshot covers it until it paints again.
   */
  inline?: AppGuestTarget;
  /** The account viewing an inline widget: its pictures are saved under it. */
  accountId?: string;
  /** An inline page's first paint (true) and its loss (false, its guest replaced). */
  onPainted?: (painted: boolean) => void;
}) {
  const unusedLayerRef = useRef<HTMLDivElement | null>(null);
  const layerRef = residentLayerRef ?? unusedLayerRef;
  const installed = useInstalledApps(LOCAL_HOST);
  const claimOf = useCallback(
    () => pageKey === undefined ? undefined : appViewStore.claims.get(pageKey),
    [pageKey]
  );
  const { surface, failed } = useAppActivation(appId, kind, managed);
  const boxRef = useRef<HTMLDivElement | null>(null);
  /** 整格大小的那层,在裁剪框里按偏移摆;webview 填满它。 */
  const innerRef = useRef<HTMLDivElement | null>(null);
  const webviewRef = useRef<BrowserWebviewElement | null>(null);
  const guestReadyRef = useRef<BrowserWebviewElement | null>(null);
  const [guestBinding] = useState(() => new AppGuestBinding({
    bind: (webContentsId, target) => rpc.extensions.bindSurface({ ...target, webContentsId, extensionId: appId, tabKind: kind }),
    retarget: (webContentsId, target) => rpc.extensions.retargetSurface({ ...target, webContentsId }),
  }));
  const guestTeardownRef = useRef<(() => void) | null>(null);
  /** 页此刻登记在哪一格名下(仅为了切走时把那一格的登记清掉)。 */
  const registeredRef = useRef<{ sessionId: string | null; tabId: string } | null>(null);
  /** 上一位认领方那一格的观察者;换格或卸载时先拆。 */
  const teardownRef = useRef<(() => void) | null>(null);
  const lastReportRef = useRef<string>('');
  const occludedRef = useRef(false);
  /** 每次指向的序号:A→B→A 快速切换时,晚落地的 B 那次不许再往登记表里写。 */
  const aimSeqRef = useRef(0);
  const { theme } = useTheme();
  const { i18n } = useTranslation();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const paintedRef = useRef(false);
  // An inline page's target and viewer, read when its guest binds or a picture is taken: a new target object retargets
  // the bound page (below), it never re-attaches the guest.
  const inlineRef = useRef(inline);
  inlineRef.current = inline;
  const isInline = inline !== undefined;
  /** The document this page is drawn in: the main window's, or a pop-out's (@@@page-window). */
  const ownDocument = () => boxRef.current?.ownerDocument ?? document;
  const manifest = installed.state === 'value' ? installed.value.manifestFor(appId) : undefined;
  useNoteAppOpened(manifest, i18n.language, installed.state === 'value' ? installed.value.origins?.[appId] : undefined, isInline, managed, claimOf() === undefined);
  // @@@widget-ready - a widget whose App declares this interface says itself when its content is drawn (gugu.ready()):
  // its snapshot stays over it until then, and the snapshot is taken again at that moment.
  const waitsForReadyRef = useRef(false);
  waitsForReadyRef.current = isInline && manifest !== undefined && manifest.apiVersion >= EXTENSION_WIDGET_READY_API_VERSION;
  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;
  const onPaintedRef = useRef(onPainted);
  onPaintedRef.current = onPainted;
  const [inlinePainted, setInlinePainted] = useState(false);
  const lastCaptureRef = useRef(-Infinity);
  const capturingRef = useRef(false);
  const pendingCaptureRef = useRef(false);
  const captureTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const capture = useCallback(function capture() {
    clearTimeout(captureTimerRef.current);
    const widgetId = inlineRef.current?.widget?.id;
    const element = boxRef.current;
    const account = widgetSnapshots.capture();
    const webContentsId = guestBinding.boundWebContentsId;
    if (!widgetId || !element || !account || accountIdRef.current !== account.accountId || webContentsId === null
      || !paintedRef.current || element.ownerDocument.visibilityState === 'hidden' || !element.isConnected) return;
    const view = element.ownerDocument.defaultView ?? window;
    const { clip } = clippedElementBox(element, { left: 0, top: 0, width: view.innerWidth, height: view.innerHeight });
    if (clip.width <= 0 || clip.height <= 0 || !isElementVisible(element, { opacity: true })) return;
    if (capturingRef.current) { pendingCaptureRef.current = true; return; }
    const remaining = 2_000 - (performance.now() - lastCaptureRef.current);
    if (remaining > 0) { captureTimerRef.current = setTimeout(capture, remaining); return; }
    const width = element.clientWidth;
    if (width <= 0) return;
    lastCaptureRef.current = performance.now();
    capturingRef.current = true;
    const theme = themeRef.current;
    // Bound to the account now: a picture that lands after a switch goes nowhere (no account the replica follows: none shown).
    const shown = widgetSnapshot.key(widgetId, theme, widgetWidthBucket(width)) ? widgetSnapshot.at(widgetId, theme, widgetWidthBucket(width)) : null;
    void rpc.extensions.captureWidget({ webContentsId, widgetId }).then(async reply => {
      if (!reply.success || !reply.data) return;
      const blob = await widgetSnapshotWebP(reply.data, width);
      if (blob && await widgetSnapshots.put(account, widgetId, theme, width, blob)) shown?.set(await widgetSnapshotDataUrl(blob));
    }).catch(error => log.warn('Widget picture could not be saved:', error))
      .finally(() => {
        capturingRef.current = false;
        if (pendingCaptureRef.current) { pendingCaptureRef.current = false; capture(); }
      });
  }, [guestBinding]);
  useEffect(() => () => { clearTimeout(captureTimerRef.current); pendingCaptureRef.current = false; }, [capture]);

  /** 尺寸与可见性报给桥(它会去重);没绑定时无处可报,静默。 */
  const report = useCallback((visible: boolean, width: number, height: number, following = false, placed?: { page: Box; clip: Box }) => {
    const webContentsId = guestBinding.boundWebContentsId;
    if (webContentsId === null || guestReadyRef.current !== webviewRef.current) return;
    const element = webviewRef.current, clipElement = boxRef.current;
    if (!element || !clipElement) return;
    const metrics = nativeAppSurfaceMetrics(element, clipElement, visible, width, height, following ? occludedRef.current : undefined, placed);
    occludedRef.current = metrics.occluded ?? false;
    const key = JSON.stringify(metrics);
    if (key === lastReportRef.current) return;
    lastReportRef.current = key;
    void rpc.extensions
      .reportLayout({ webContentsId, ...metrics })
      .catch((error: unknown) => log.warn('Failed to report extension surface layout:', error));
  }, [guestBinding]);

  /** 把页交给此刻的认领方:第一次是 bind,之后每换一格是 retarget。没有认领方就只记账。 */
  const aimAt = useCallback(
    (claim: AppViewClaim | undefined) => {
      if (managed) {
        if (claim) appViewStore.setHostPageReady(claim.token);
        return;
      }
      const webview = webviewRef.current;
      if (!webview || guestReadyRef.current !== webview) return;
      const seq = ++aimSeqRef.current;
      const previous = registeredRef.current;
      if (previous && (!claim || previous.sessionId !== (claim.sessionId ?? null) || previous.tabId !== claim.tabId)) {
        appSurfaceStore.setWebContentsId(previous.sessionId, previous.tabId, null);
        registeredRef.current = null;
      }
      const inlineTarget = inlineRef.current;
      if (!claim && !inlineTarget) return;
      const target = inlineTarget ?? {
        // Where it is (`AppWhere`): a group's side panel works on no working copy, a session's tab is in its agent's chat.
        workspace: claim?.sessionId ? sessionWorkspace(claim.sessionId) : claim?.workspace ?? null,
        // A chat's slot is in that chat; a session's slot in the person's private chat with its agent.
        conversation: claim?.chatId ?? claim?.conversation ?? null,
        ...(claim?.resourceChat ? { resourceChat: claim.resourceChat } : {}),
        tabId: claim?.tabId ?? '',
        viewState: claim?.viewState,
        navigation: claim?.navigation,
        ...(claim?.itemId ? { itemId: claim.itemId } : {}),
        ...(claim?.filePath ? { filePath: claim.filePath, ...(claim.byHost ? { byHost: true } : {}) } : {}),
        ...(claim?.takeOpening ? { opening: claim.takeOpening() } : {}),
      };
      void guestBinding.aim(target)
        .then((result) => {
          if (!result) return;
          if (!result.success) {
            log.warn('Extension surface binding refused:', result.error);
            return;
          }
          const { webContentsId } = result;
          if (inlineTarget) {
            const box = boxRef.current;
            if (box) report(ownDocument().visibilityState === 'visible', box.clientWidth, box.clientHeight);
            return;
          }
          if (!claim) return;
          // The slot that claimed it can now reach this page (its header's toolbar / menu, 摩擦单 F13).
          appViewStore.setSurface(claim.token, webContentsId);
          // 这期间又指向别处了:登记表归最新那次管,这次的落地只算 bind 成功,别的不写。
          if (seq !== aimSeqRef.current) return;
          // Where its chrome (title / badge / error, the toolbar's commands) finds it: by the slot's session, none for a
          // slot in no session (a group's panel, the rail's page before any session).
          registeredRef.current = { sessionId: claim.sessionId ?? null, tabId: claim.tabId };
          appSurfaceStore.setWebContentsId(claim.sessionId ?? null, claim.tabId, webContentsId);
          // bind 之前的尺寸汇报都无处可去;现在补一次,让页第一帧就按真实宽度排版。
          lastReportRef.current = '';
          const layer = layerRef.current;
          if (layer) {
            const { full, clip } = boxOf(claim.element, layer);
            report(clip.width > 0 && clip.height > 0 && ownDocument().visibilityState === 'visible', full.width, full.height);
          }
        })
        .catch((error: unknown) => {
          log.warn('Extension surface binding failed:', error);
        });
    },
    [guestBinding, layerRef, report, managed]
  );
  // A new target for the inline page (its message or data changed): the bound guest is retargeted, never re-attached.
  useEffect(() => { if (inline) aimAt(undefined); }, [inline, aimAt]);

  /** Whether this page's document has drawn: the resident page notes it in the store, an inline one tells its bubble. */
  const notePainted = useCallback((painted: boolean) => {
    paintedRef.current = painted;
    if (pageKey) appViewStore.pagePainted(pageKey, painted);
    if (isInline) {
      setInlinePainted(painted);
      onPaintedRef.current?.(painted);
    }
  }, [pageKey, isInline]);

  const attachWebview = useCallback(
    (element: BrowserWebviewElement | null) => {
      guestTeardownRef.current?.();
      guestTeardownRef.current = null;
      webviewRef.current = element;
      clearTimeout(captureTimerRef.current);
      pendingCaptureRef.current = false;
      guestReadyRef.current = null;
      guestBinding.reset();
      notePainted(false);
      ++aimSeqRef.current;
      if (!element) return;
      let fallback: ReturnType<typeof setTimeout> | undefined;
      let loaded: ReturnType<typeof setTimeout> | undefined;
      let changed: ReturnType<typeof setTimeout> | undefined;
      let frame = 0;
      const clearGuestTimers = () => {
        clearTimeout(fallback); clearTimeout(loaded); clearTimeout(changed);
        if (frame) cancelAnimationFrame(frame);
      };
      const painted = () => {
        if (webviewRef.current !== element) return;
        clearTimeout(fallback);
        notePainted(true);
        capture();
      };
      const ready = () => {
        if (webviewRef.current !== element || !element.isConnected) return;
        // Read the id only at this guest's dom-ready, never from a delayed
        // binding reply after Electron has already replaced the guest (#7514).
        guestBinding.ready(element.getWebContentsId());
        guestReadyRef.current = element;
        aimAt(claimOf());
        if (isInline && !waitsForReadyRef.current) fallback = setTimeout(painted, PAINT_FALLBACK_MS);
        else if (isInline) fallback = setTimeout(() => {
          log.warn(`Widget did not call gugu.ready() in ${WIDGET_READY_TIMEOUT_MS / 1_000}s; showing it as it is`, { kind, extensionId: appId });
          painted();
        }, WIDGET_READY_TIMEOUT_MS);
      };
      // guest 崩了:旧的 webContents id 作废,绑定也作废。重载一次,dom-ready 会再来一遍、重新 bind;
      // ❌ 不能留着一个死 id 等下一次认领去 retarget —— 那只会换来一条 warn 和一格永远的空白。
      const gone = () => {
        if (webviewRef.current !== element) return;
        log.warn('Extension surface render process gone; reloading', { kind });
        clearGuestTimers();
        notePainted(false);
        guestReadyRef.current = null;
        guestBinding.reset();
        ++aimSeqRef.current;
        registeredRef.current = null;
        element.reload();
      };
      // @@@page-failure - a document that did not load cannot say so itself (what a loaded page throws comes through the App
      // runtime's own reportError): the host says it as the page's error, and whoever claims the page next has it built
      // afresh. A page that threw is left as it is (it may hold unsaved work) until the person reloads it (reloadAppPage).
      const failed = (event: Event) => {
        const failure = event as Event & { errorCode?: number; errorDescription?: string; isMainFrame?: boolean };
        if (webviewRef.current !== element || !pageKey || failure.isMainFrame === false || failure.errorCode === -3) return;
        appViewStore.pageFailed(pageKey);
        appSurfaceStore.sayOfPage(pageKey, { error: failure.errorDescription || 'The page did not load' });
      };
      element.addEventListener('dom-ready', ready);
      element.addEventListener('render-process-gone', gone);
      element.addEventListener('did-fail-load', failed);
      // Loaded is enough for a widget (its snapshot is waiting) unless it says when it is ready; any other page shows at its
      // first contentful paint, or after 3s.
      const load = () => { if (isInline && !waitsForReadyRef.current) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { loaded = setTimeout(painted, LOADED_WIDGET_DELAY_MS); }); }); };
      element.addEventListener('did-finish-load', load);
      const signal = (event: Event) => {
        const channel = (event as Event & { channel: string }).channel;
        if (channel === (waitsForReadyRef.current ? 'gugu-page-ready' : 'gugu-page-painted')) painted();
        else if (channel === 'gugu-widget-changed') { clearTimeout(changed); changed = setTimeout(capture, 1_000); }
      };
      element.addEventListener('ipc-message', signal);
      // Same reason for Esc: pressed in the guest, it leaves full screen here (tab-fullscreen).
      const escape = (event: Event) => { if ((event as Event & { channel: string }).channel === 'gugu-guest-escape') tabFullscreen.exit(); };
      element.addEventListener('ipc-message', escape);
      // A tab's page is zoomed by the host, remembered per App (zoom B); a widget in a message keeps the chat's size.
      const box = isInline ? null : element.closest<HTMLElement>('[data-extension-view]');
      const offZoom = box ? bindAppPageZoom(box, element, appId) : null;
      guestTeardownRef.current = () => {
        offZoom?.();
        element.removeEventListener('dom-ready', ready);
        element.removeEventListener('render-process-gone', gone);
        element.removeEventListener('did-fail-load', failed);
        element.removeEventListener('ipc-message', signal);
        element.removeEventListener('ipc-message', escape);
        element.removeEventListener('did-finish-load', load);
        clearGuestTimers();
      };
    },
    [aimAt, claimOf, guestBinding, kind, isInline, appId, capture, notePainted, pageKey]
  );

  // 认领方一换(切会话 / 换 tab / 聊天栏换会话)→ 重新指向 + 重新摆位。
  useLayoutEffect(
    () => isInline ? undefined : reaction(
        () => claimOf(),
        (claim) => aimAt(claim),
        { fireImmediately: true }
      ),
    [aimAt, claimOf, isInline]
  );

  // 摆位与尺寸汇报:跟着认领方那一格走;一格都没有就藏起来。
  useLayoutEffect(
    () => isInline ? undefined : reaction(
        () => claimOf(),
        (claim, previous) => {
          teardownRef.current?.();
          teardownRef.current = null;
          const box = boxRef.current;
          const layer = layerRef.current;
          if (!box || !layer) return;
          if (!claim) {
            releaseHiddenFocus(box, previous);
            box.style.visibility = 'hidden';
            if (managed) box.style.opacity = '0';
            box.inert = true;
            report(false, 0, 0);
            return;
          }
          let followedAt = -Infinity;
          let settled = 0;
          // `sample`: place and hit-test (@@@occlusion-watch asked, the slot settled). `moving`: placed because the slot
          // moved (a frame of a panel's motion): occlusion is not sampled again — a hit test right after the motion's
          // writes lays out the whole page in that frame —, it is deferred until the slot holds still for MOVING_MS, when
          // `look` takes it. `geometry`: followBox saw no motion (a scroll): placed from where the slot is now, hit-tested at
          // once only if something may cover what is shown of it or have stopped covering it (@@@scroll-look).
          // Placed without a hit test: a frame of a motion, or a scroll where nothing may cover what is shown of it.
          const keepsLook = (how: 'sample' | 'moving' | 'geometry', shownAt: Box) => {
            if (how === 'moving') return true;
            const guest = webviewRef.current;
            // A claim inside a raised Sheet can be above its own backdrop while the portalled guest is below it.
            // Use the same stacking reference as report(); a point that misses the pre-placement guest is inconclusive.
            return how === 'geometry' && guest !== null && !mayBeCovered(guest, shownAt, occludedRef.current);
          };
          const place = (how: 'sample' | 'moving' | 'geometry' = 'sample') => {
            if (how === 'moving') {
              followedAt = performance.now();
              window.clearTimeout(settled);
              settled = window.setTimeout(look, MOVING_MS);
            }
            // Everything this placing reads is read before it writes (@@@place-reads-first): a read after the box's writes laid the
            // whole page out again, in every frame of a panel's motion.
            const { full, clip, origin, opacity } = boxOf(claim.element, layer);
            const following = keepsLook(how, { left: origin.left + clip.left, top: origin.top + clip.top, width: clip.width, height: clip.height });
            const shown =
              clip.width > 0 &&
              clip.height > 0 &&
              claim.element.isConnected &&
              isElementVisible(claim.element, { opacity: true });
            // Rounded where the place it is put in is rounded (the assistant panel's card): clipped as that place clips.
            const corners = pageCorners(getComputedStyle(claim.element), full, clip);
            if (!shown) releaseHiddenFocus(box, claim);
            box.style.left = `${clip.left}px`;
            box.style.top = `${clip.top}px`;
            box.style.width = `${clip.width}px`;
            box.style.height = `${clip.height}px`;
            Object.assign(box.style, corners);
            box.style.visibility = shown ? 'visible' : 'hidden';
            // A page shown as a modal (@@@page-modal) is above the whole shell: the page in it is drawn over that modal's layer.
            const ancestors = ancestorsOf(claim.element);
            const staged = ancestors.some((element) => element.hasAttribute('data-agent-stage'));
            box.style.pointerEvents = staged ? 'none' : '';
            box.style.zIndex = staged ? '-1' : ancestors.some((element) => element.hasAttribute('data-page-modal'))
              ? 'calc(var(--z-settings) + 1)'
              : ancestors.some((element) => element.hasAttribute('data-tab-fullscreen'))
                ? 'var(--z-pane-fullscreen-resident)'
                : 'var(--z-pane-resident)';
            // Drawn as its slot is, fading with its panel. Hidden, only a managed page is made clear (a guest under
            // opacity 0 stops drawing).
            box.style.opacity = managed && !shown ? '0' : opacity < 1 ? String(opacity) : managed ? '1' : '';
            // Only when it changes: setting the attribute again is a page change too (@@@occlusion-watch), and would ask for
            // this placing again.
            if (box.inert !== !shown) box.inert = !shown;
            const inner = innerRef.current;
            if (inner) {
              inner.style.left = `${full.left - clip.left}px`;
              inner.style.top = `${full.top - clip.top}px`;
              inner.style.width = `${full.width}px`;
              inner.style.height = `${full.height}px`;
            }
            // The page fills `inner` and the clip is `box`: where they now are is where they were just placed.
            const at = (b: Box): Box => ({ left: origin.left + b.left, top: origin.top + b.top, width: b.width, height: b.height });
            report(shown && ownDocument().visibilityState === 'visible', full.width, full.height, following, { page: at(full), clip: at(clip) });
          };
          // A real sample, or, mid-motion, the same one deferred until the slot holds still (❌ a placing that keeps the
          // last sample: it would also stretch the motion window it is waiting out).
          function look() {
            const wait = followedAt + MOVING_MS - performance.now();
            window.clearTimeout(settled);
            if (wait > 0) settled = window.setTimeout(look, wait);
            else place();
          }
          place();
          const stopFollowing = followBox(claim.element, (moving) => place(moving ? 'moving' : 'geometry'));
          const stopOcclusion = watchPageOcclusion(claim.element, look);
          teardownRef.current = () => {
            window.clearTimeout(settled);
            stopFollowing();
            stopOcclusion();
          };
        },
        { fireImmediately: true }
      ),
    // surface 进依赖:页的框(boxRef)要等激活之后才渲染出来,而那时认领方可能早就在了 ——
    // 不重订这条反应,它就停在「fireImmediately 那次没框可摆」上,直到下一次切会话才醒。
    [claimOf, layerRef, report, surface, managed, isInline]
  );

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!isInline || !box) return;
    const doc = box.ownerDocument;
    const layout = () => report(doc.visibilityState === 'visible', box.clientWidth, box.clientHeight);
    const resize = new ResizeObserver(layout);
    resize.observe(box);
    doc.addEventListener('visibilitychange', layout);
    layout();
    // Leaving the reader's view (under half shown), the widget's picture is taken: the bubble shows it once the row goes.
    let seen = false;
    const leaving = new IntersectionObserver(([entry]) => {
      const shown = (entry?.intersectionRatio ?? 0) >= 0.5;
      if (seen && !shown) capture();
      seen = shown;
    }, { threshold: 0.5 });
    leaving.observe(box);
    return () => { resize.disconnect(); leaving.disconnect(); doc.removeEventListener('visibilitychange', layout); };
  }, [isInline, surface, report, capture]);

  useEffect(
    () => () => {
      teardownRef.current?.();
      // 常驻页没了(扩展停用 / 卸载 / 最久没用被销毁):它说过的话一起清掉,再开从清单标题重新开始。
      if (pageKey !== undefined) appSurfaceStore.forgetShared(pageKey);
    },
    [pageKey]
  );

  // A page stays clear until it has painted: a widget's snapshot shows through, any other page has the loading mark over it.
  const unpainted = !managed && !failed && (isInline ? !inlinePainted : !pageKey || !appViewStore.paintedPages.has(pageKey));
  // The mark and its fallback start together, when the page is asked for (not at its guest's dom-ready), and end together:
  // a page that never says it painted is shown after three seconds (a widget's waits for its guest, above).
  const marked = unpainted && !!pageKey && !!claimOf();
  useEffect(() => {
    if (!marked) return undefined;
    const fallback = setTimeout(() => appViewStore.pagePainted(pageKey!), PAINT_FALLBACK_MS);
    return () => clearTimeout(fallback);
  }, [marked, pageKey]);
  // Not started yet, its box is still placed: the loading mark shows from the moment the page is asked for.
  if (!surface && !managed && inline) return null;
  const page = managed && manifest ? <AppSettingsPage key={`${manifest.version}:${JSON.stringify(manifest.settings)}`} manifest={manifest} active={claimOf() !== undefined} /> : surface ? isInline
    // In a message the page scrolls and is clipped with its bubble, which a view of its own cannot.
    ? <webview
      key={`${appId}:${surface.partition}`}
      ref={attachWebview}
      src={surface.entryUrl}
      partition={surface.partition}
      className={`h-full w-full bg-background ${unpainted ? 'opacity-0' : ''}`}
    />
    : <AppPageView key={`${appId}:${surface.partition}:${surface.entryUrl}`} onPage={attachWebview} src={surface.entryUrl} partition={surface.partition} className="h-full w-full bg-background" />
  : null;
  if (inline) return <div ref={boxRef} className={`h-full w-full overflow-hidden ${unpainted ? '' : 'bg-background'}`} data-extension-view={kind} data-widget-message={inline.widget?.messageId}>{page}</div>;
  return (
    <div
      ref={boxRef}
      className={`pointer-events-auto absolute overflow-hidden ${unpainted ? '' : 'bg-background'}`}
      style={{ visibility: 'hidden', opacity: managed ? 0 : undefined, left: 0, top: 0, width: 0, height: 0 }}
      data-extension-view={kind}
      data-extension-item={itemId}
    >
      <div ref={innerRef} className="absolute" style={{ left: 0, top: 0, width: 0, height: 0 }}>
        {failed ? <AppActivationFailure /> : page}
      </div>
      {marked ? <PageLoading /> : null}
    </div>
  );
});
