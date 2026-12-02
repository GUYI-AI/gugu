import { reaction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { AUX_WINDOW_NAME_PREFIX, AUX_WINDOW_SHOW } from '@shared/aux-window';
import { desktopIpc } from '@/platform/desktopIpc';
import type { BrowserWebviewElement } from '@renderer/features/browser/browser-webview-types';
import { TabKindMark } from '@renderer/features/extensions/extension-mark';
import { extensionSurfaceStore } from '@renderer/features/extensions/extension-surface-store';
import { ExtensionTabToolbar } from '@renderer/features/extensions/extension-tab-toolbar';
import { extensionViewStore } from '@renderer/features/extensions/extension-view-store';
import { peekInstalledAppsTracked } from '@renderer/features/extensions/installed-extensions';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { messageForUser } from '@/lib/userFacingError';
import { useAppPageTab } from '@renderer/features/extensions/extension-tab-provider';
import { Unknown } from '@/components/ui/Unknown';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { sessionView } from '@renderer/features/sessions/view';
import { WindowTabPane, WindowTabPaneContent } from '@renderer/features/sessions/view/window-tab-pane';
import { readChatSummary } from '@/lib/chatSummariesBridge';
import { TabStripShell } from '@renderer/features/tabs/tab-bar';
import { TabChip, TabSlot } from '@renderer/features/tabs/tab-bar/tab-chip';
import { mirrorDocument, bridgeHotkeys } from '@renderer/lib/aux-document';
import { installGuestPress } from '@/lib/guest-press';
import { ShellTitlebarDragRegion } from '@renderer/lib/components/titlebar/shell-titlebar';
import { rpc } from '@renderer/lib/ipc';
import { WorkspaceContentLayout } from '@renderer/lib/layout/workspace-layout';
import { log } from '@renderer/utils/logger';
import { setAuxLayer } from './aux-layers';
import { auxLeadingReserve } from './aux-window-chrome';
import { auxWindows, type AuxChatTabContent, type AuxTabContent, type AuxWindow } from './aux-windows';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { ScreenBlockContext, type ScreenBlockPlace } from './screen-block-context';
import { windowClosed, windowFocused } from './screen-layout-actions';
import { ChatBlock } from './screen-frame';

/**
 * 单独成窗的那几扇窗(spec session-page「一屏几块」,照 VS Code 的浮动编辑器窗口):同一个渲染进程开一扇同源空白窗,
 * 把那块的界面直接画进去 —— 数据、会话、终端都是同一份,只是画在另一扇窗里。挂在会话页的根上(和 App 的页同层),
 * 不在 Workspace 里:那棵树会因为对话页「新建 Agent」整棵换掉,窗里的东西不该跟着没了。
 *
 * 搬进窗、关窗回来各重建一次界面:终端接回同一个进程、记录不丢;浏览器页签、App 的页会重新载入(网页换了窗口必然如此)。
 */
export const AuxWindowHost = observer(function AuxWindowHost() {
  return (
    <>
      {[...auxWindows.windows.values()].map((window) => (
        <AuxWindowFrame key={window.id} window={window} />
      ))}
    </>
  );
});

type Mounted = { win: Window; root: HTMLElement; layer: HTMLElement };

const AuxWindowFrame = observer(function AuxWindowFrame({ window: aux }: { window: AuxWindow }) {
  const { id } = aux;
  const [mounted, setMounted] = useState<Mounted | null>(null);

  useLayoutEffect(() => {
    const at = aux.at;
    const features = ['width=1040', 'height=760', ...(at ? [`left=${Math.round(at.screenX - 120)}`, `top=${Math.round(at.screenY - 20)}`] : [])];
    const win = window.open('about:blank', `${AUX_WINDOW_NAME_PREFIX}${id}`, features.join(','));
    if (!win) {
      log.warn('[aux-window] the window could not be opened', { id });
      windowClosed(id);
      return;
    }
    const doc = win.document;
    const stopMirror = mirrorDocument(document, doc);
    Object.assign(doc.body.style, { margin: '0', height: '100vh', overflow: 'hidden' });
    // 界面根:和会话页的挂载点同一套皮肤(深浅色、咕咕皮肤的作用域)。
    const skinSource = (window as Window & { __EMDASH_MOUNT__?: HTMLElement }).__EMDASH_MOUNT__ ?? document.querySelector('.gugu-skin');
    const root = doc.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column';
    const copySkin = () => {
      root.className = skinSource?.className ?? 'gugu-skin';
    };
    copySkin();
    const skinObserver = new MutationObserver(copySkin);
    if (skinSource) skinObserver.observe(skinSource, { attributes: true, attributeFilter: ['class'] });
    // 菜单、浮层、提示落在这扇窗里(不然会开在主窗上)。
    const layer = doc.createElement('div');
    layer.className = root.className;
    doc.body.append(root, layer);

    const stopHotkeys = bridgeHotkeys(doc);
    const stopGuestPress = installGuestPress(win);
    let closingOurselves = false;
    const onFocus = () => windowFocused(id);
    const onGone = () => {
      if (!closingOurselves) windowClosed(id);
    };
    win.addEventListener('focus', onFocus);
    win.addEventListener('pagehide', onGone);
    const stopLayer = setAuxLayer(doc, layer);
    auxWindows.setHandle(id, win);
    setMounted({ win, root, layer });
    const stopReveal = revealWhenDrawn(win, `${AUX_WINDOW_NAME_PREFIX}${id}`);

    return () => {
      closingOurselves = true;
      stopReveal();
      win.removeEventListener('focus', onFocus);
      win.removeEventListener('pagehide', onGone);
      stopHotkeys();
      stopGuestPress();
      stopLayer();
      skinObserver.disconnect();
      stopMirror();
      setMounted(null);
      if (!win.closed) win.close();
    };
    // 一扇窗一生只开一次;它装的东西不换(换 = 关了重开)。
  }, [id]);

  const title = useWindowTitle(aux);
  useEffect(() => {
    if (mounted) mounted.win.document.title = title;
  }, [mounted, title]);

  if (!mounted) return null;
  return createPortal(
    <UiPortalContainerProvider value={mounted.layer}>
      {aux.content.kind === 'session' ? (
        <AuxSessionPage windowId={id} projectId={aux.content.projectId} sessionId={aux.content.sessionId} />
      ) : aux.content.kind === 'chat' ? (
        <AuxChatPage windowId={id} chatId={aux.content.chatId} />
      ) : aux.content.kind === 'tab' || aux.content.kind === 'chat-tab' ? (
        <AuxTabPage windowId={id} content={aux.content} />
      ) : (
        <AuxAppPage windowId={id} tabKind={aux.content.tabKind} />
      )}
    </UiPortalContainerProvider>,
    mounted.root
  );
});

/** 界面画好了才露出来,最多等这么久(内容一直没来:照样露出来,记一条警告 —— ❌ 双击了却什么窗都没有)。 */
const REVEAL_BOUND_MS = 1500;

/**
 * 子窗是藏着建的(electron/aux-window.ts `show: false`):等界面画进来 —— 这扇窗的页有了内容,对话的格子也有了内容
 * (对话正文由壳另一棵树 portal 进来,比页本身晚到) —— 再过两帧,请主进程露出来(AUX_WINDOW_SHOW)。
 * 露出来就是一扇画好的窗,❌ 一扇空白窗再等内容(轻窗基线 12-02:Mac 白约 100 ms、Windows 约 630 ms)。
 * 没有桌面主进程(网页版的窗是浏览器开的,本来就露着):照旧给它焦点。
 */
function revealWhenDrawn(win: Window, name: string): () => void {
  const ipc = desktopIpc();
  if (!ipc) {
    win.focus();
    return () => {};
  }
  const doc = win.document;
  let done = false;
  const drawn = () => {
    const page = doc.querySelector('[data-aux-window]');
    if (!page?.firstElementChild) return false;
    const slot = page.querySelector('[data-chat-slot]');
    return !slot || slot.childElementCount > 0;
  };
  const show = () => {
    if (!win.closed) void ipc.invoke(AUX_WINDOW_SHOW, name);
  };
  const reveal = (late: boolean) => {
    if (done) return;
    done = true;
    observer.disconnect();
    clearTimeout(bound);
    if (late) {
      log.warn('[aux-window] shown before its content was drawn', { name, boundMs: REVEAL_BOUND_MS });
      show();
      return;
    }
    // Two frames in that window: its first frame with the content is painted before it shows.
    win.requestAnimationFrame(() => win.requestAnimationFrame(show));
  };
  // The opener's MutationObserver watches the child document (same process, as mirrorDocument does).
  const observer = new MutationObserver(() => { if (drawn()) reveal(false); });
  observer.observe(doc.body, { childList: true, subtree: true });
  const bound = setTimeout(() => reveal(true), REVEAL_BOUND_MS);
  if (drawn()) reveal(false);
  return () => {
    done = true;
    observer.disconnect();
    clearTimeout(bound);
  };
}

function useWindowTitle(aux: AuxWindow): string {
  // 一枚页签的窗:标题是它那条会话(页签自己的名字由各类页签各自画,窗口标题认会话就够分清)。
  if (aux.content.kind === 'session' || aux.content.kind === 'tab') {
    const { sessionId } = aux.content;
    return sessionRegistry.get(sessionId)?.sessions.get(sessionId)?.data.title ?? '';
  }
  // 一个对话,或它的一枚页签:标题是那个对话。
  if (aux.content.kind === 'chat' || aux.content.kind === 'chat-tab') return readChatSummary(aux.content.chatId)?.name ?? '';
  const { tabKind } = aux.content;
  // ❌ the raw kind while not known.
  return peekInstalledAppsTracked()?.allTabContributions.find((entry) => entry.kind === tabKind)?.title ?? '';
}

/** 窗里的会话页:和屏上一块里的那一页是同一个东西,只是这扇窗就是它的一块(它是唯一一块,焦点跟着这扇窗)。 */
const AuxSessionPage = observer(function AuxSessionPage({
  windowId,
  projectId,
  sessionId,
}: {
  windowId: string;
  projectId: string;
  sessionId: string;
}) {
  const focused = auxWindows.focusedWindowId === windowId;
  const place = useMemo<ScreenBlockPlace>(
    () => ({ blockId: null, focused, multi: false, windowId }),
    [focused, windowId]
  );
  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-aux-window={windowId}>
      {/* A window of its own is its own screen: shown whatever the main window hides. */}
      <SurfaceShownContext.Provider value={true}>
        <ScreenBlockContext.Provider value={place}>
          <sessionView.WrapView projectId={projectId} sessionId={sessionId}>
            <WorkspaceContentLayout titlebarSlot={<ShellTitlebarDragRegion />} mainPanel={<sessionView.MainPanel />} />
          </sessionView.WrapView>
        </ScreenBlockContext.Provider>
      </SurfaceShownContext.Provider>
    </div>
  );
});

/**
 * 窗里的一个对话(群、话题、私聊):就是屏上那块对话块 —— 同一条页签条(头像、名字、右端那排图标),对话由壳画进格子。
 * 一个对话同一时刻只画在一处(格子 `chat:<id>` 只有一个):它在窗里就不在这屏上(openInWindow、raiseWindowOf)。
 */
const AuxChatPage = observer(function AuxChatPage({ windowId, chatId }: { windowId: string; chatId: string }) {
  const focused = auxWindows.focusedWindowId === windowId;
  const place = useMemo<ScreenBlockPlace>(
    () => ({ blockId: null, focused, multi: false, windowId }),
    [focused, windowId]
  );
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground" data-aux-window={windowId}>
      <ShellTitlebarDragRegion />
      {/* A window of its own is its own screen: shown whatever the main window hides. */}
      <SurfaceShownContext.Provider value={true}>
        <ScreenBlockContext.Provider value={place}>
          <ChatBlock chatId={chatId} />
        </ScreenBlockContext.Provider>
      </SurfaceShownContext.Provider>
    </div>
  );
});

/** 窗里的一枚页签:它那条会话的上下文里,画它那一格。那一格没了(✕ 掉了它)窗就关。 */
const AuxTabPage = observer(function AuxTabPage({ windowId, content }: { windowId: string; content: AuxTabContent | AuxChatTabContent }) {
  const { home, paneId } = content;
  useEffect(
    () =>
      reaction(
        () => home.windowPanes.has(paneId),
        (open) => {
          if (!open) auxWindows.remove(windowId);
        },
        { fireImmediately: true }
      ),
    [home, paneId, windowId]
  );
  const focused = auxWindows.focusedWindowId === windowId;
  const place = useMemo<ScreenBlockPlace>(
    () => ({ blockId: null, focused, multi: false, windowId }),
    [focused, windowId]
  );
  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-aux-window={windowId}>
      {/* A window of its own is its own screen: shown whatever the main window hides. */}
      <SurfaceShownContext.Provider value={true}>
        <ScreenBlockContext.Provider value={place}>
          {content.kind === 'tab' ? (
            <sessionView.WrapView projectId={content.projectId} sessionId={content.sessionId}>
              <WindowTabPane windowId={windowId} paneId={paneId} />
            </sessionView.WrapView>
          ) : (
            // A chat's tab: the same strip and content, from the chat's strip (its content drawn by the shell into its slot).
            <div className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground" data-aux-window={windowId}>
              <ShellTitlebarDragRegion />
              <WindowTabPaneContent windowId={windowId} paneId={paneId} paneLayout={content.home} />
            </div>
          )}
        </ScreenBlockContext.Provider>
      </SurfaceShownContext.Provider>
    </div>
  );
});

/** 窗里的 App:顶上一条页签条(只有它一枚),下面是它的页。 */
const AuxAppPage = observer(function AuxAppPage({ windowId, tabKind }: { windowId: string; tabKind: string }) {
  const { contribution, label, tooltip, unknown, failed, retry } = useAppPageTab(extensionSurfaceStore.said(null, `window:${windowId}`), tabKind);
  const focused = auxWindows.focusedWindowId === windowId;
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground" data-aux-window={windowId}>
      <ShellTitlebarDragRegion />
      <TabStripShell leadingReservePx={auxLeadingReserve()}>
        <TabSlot data-app-window-tab={tabKind}>
          <TabChip
            isActive
            isFocusedPane={focused}
            label={label}
            title={tooltip}
            labelSlot={unknown ? <Unknown className="w-20" /> : undefined}
            preSlot={<TabKindMark kind={tabKind} />}
            closeLabel={label}
            onClose={() => windowClosed(windowId)}
          />
        </TabSlot>
      </TabStripShell>
      {contribution ? (
        <>
          <ExtensionTabToolbar tabKind={tabKind} sessionId={null} tabId={`window:${windowId}`} />
          <AuxExtensionSurface windowId={windowId} tabKind={tabKind} extensionId={contribution.extensionId} />
        </>
      ) : failed ? <ReadFailedLine className="p-3" message={messageForUser(failed)} onRetry={retry} />
        : contribution === null ? <Unknown className="block h-auto w-full min-h-0 flex-1 rounded-none" /> : null}
    </div>
  );
});

/**
 * App 在窗里的那张页。主窗那层的页摆不到另一扇窗里(它按主窗里一格的位置浮在上面),网页也不能挪窗不重载 ——
 * 所以窗里另开一张,主窗那张(此刻没有谁要它)收掉:同一时刻仍只有一张在跑。关窗时这张关掉,主窗那层再开一张。
 */
function AuxExtensionSurface({ windowId, tabKind, extensionId }: { windowId: string; tabKind: string; extensionId: string }) {
  const [surface, setSurface] = useState<{ partition: string; entryUrl: string } | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const sizeWatch = useRef<ResizeObserver | null>(null);
  const tabId = `window:${windowId}`;

  useEffect(() => {
    // 主窗那层里它那张页此刻没人要了(它刚从一块 / 一条会话里拿过来):收掉,❌ 两张同时跑。
    extensionViewStore.forgetIdle(tabKind);
    let disposed = false;
    void rpc.extensions
      .activate({ extensionId, tabKind })
      .then((result) => {
        if (disposed) return;
        if (result.success && result.data) setSurface(result.data);
        else log.warn('[aux-window] App activation failed:', result.error);
      })
      .catch((error: unknown) => log.warn('[aux-window] App activation failed:', error));
    return () => {
      disposed = true;
    };
  }, [extensionId, tabKind]);

  const attach = useCallback(
    (element: BrowserWebviewElement | null) => {
      if (!element) return;
      element.addEventListener('dom-ready', () => {
        const webContentsId = element.getWebContentsId();
        void rpc.extensions.bindSurface({ webContentsId, extensionId, tabKind, tabId }).then((result) => {
          if (!result.success) {
            log.warn('[aux-window] App surface binding refused:', result.error);
            return;
          }
          extensionSurfaceStore.setWebContentsId(null, tabId, webContentsId);
          // 尺寸报给桥:它按真实宽度排版;窗口一改大小再报一次。
          const box = boxRef.current;
          if (!box) return;
          const report = () =>
            void rpc.extensions
              .reportLayout({ webContentsId, visible: true, width: box.clientWidth, height: box.clientHeight })
              .catch(() => {});
          report();
          // 页每载入一次(dom-ready)换一个盯尺寸的,旧的撤掉。
          sizeWatch.current?.disconnect();
          sizeWatch.current = new ResizeObserver(report);
          sizeWatch.current.observe(box);
        });
      });
    },
    [extensionId, tabId, tabKind]
  );

  useEffect(
    () => () => {
      sizeWatch.current?.disconnect();
      sizeWatch.current = null;
      extensionSurfaceStore.setWebContentsId(null, tabId, null);
    },
    [tabId]
  );

  return (
    <div ref={boxRef} className="min-h-0 flex-1 bg-background">
      {surface ? (
        <webview
          key={`${extensionId}:${surface.partition}`}
          ref={attach}
          src={surface.entryUrl}
          partition={surface.partition}
          className="h-full w-full bg-background"
        />
      ) : null}
    </div>
  );
}
