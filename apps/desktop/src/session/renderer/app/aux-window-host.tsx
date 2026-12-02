import { reaction, when } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { AUX_WINDOW_HIDE, AUX_WINDOW_SHOW } from '@shared/aux-window';
import { desktopIpc } from '@/platform/desktopIpc';
import { TabKindMark } from '@renderer/features/extensions/extension-mark';
import { extensionSurfaceStore } from '@renderer/features/extensions/extension-surface-store';
import { ExtensionSharedSlot } from '@renderer/features/extensions/extension-shared-slot';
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
import { ShellTitlebarDragRegion } from '@renderer/lib/components/titlebar/shell-titlebar';
import { WorkspaceContentLayout } from '@renderer/lib/layout/workspace-layout';
import { log } from '@renderer/utils/logger';
import { placeWindow, takeWindow, warmFirstSpare } from './aux-window-pool';
import { auxLeadingReserve } from './aux-window-chrome';
import { auxWindows, windowPlace, type AuxChatTabContent, type AuxTabContent, type AuxWindow } from './aux-windows';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { ScreenBlockContext, type ScreenBlockPlace } from './screen-block-context';
import { windowClosed, windowFocused } from './screen-layout-actions';
import { ChatBlock } from './screen-frame';
import { BlockHomeColumn } from '@renderer/features/sidebar/home-column';

/**
 * 单独成窗的那几扇窗(spec session-page「一屏几块」,照 VS Code 的浮动编辑器窗口):同一个渲染进程开一扇同源空白窗,
 * 把那块的界面直接画进去 —— 数据、会话、终端都是同一份,只是画在另一扇窗里。挂在会话页的根上(和 App 的页同层),
 * 不在 Workspace 里:那棵树会因为对话页「新建 Agent」整棵换掉,窗里的东西不该跟着没了。
 *
 * 搬进窗、关窗回来各重建一次界面:终端接回同一个进程、记录不丢;浏览器页签、App 的页会重新载入(网页换了窗口必然如此)。
 */
export const AuxWindowHost = observer(function AuxWindowHost() {
  // A spare hidden window, ready before the first double-click (aux-window-pool @@@aux-window-spare).
  useEffect(() => warmFirstSpare(), []);
  return (
    <>
      {/* A window being closed keeps its frame (and what is drawn in it) until it is off the screen (@@@aux-window-closing). */}
      {[...auxWindows.windows.values(), ...auxWindows.closing.values()].map((window) => (
        <AuxWindowFrame key={window.id} window={window} />
      ))}
    </>
  );
});

type Mounted = { win: Window; name: string; root: HTMLElement; layer: HTMLElement };

const AuxWindowFrame = observer(function AuxWindowFrame({ window: aux }: { window: AuxWindow }) {
  const { id } = aux;
  const [mounted, setMounted] = useState<Mounted | null>(null);

  useLayoutEffect(() => {
    const prepared = takeWindow(aux.bounds, aux.at);
    if (!prepared) {
      log.warn('[aux-window] the window could not be opened', { id });
      windowClosed(id);
      return;
    }
    const { win, root, layer, name } = prepared;
    let closingOurselves = false;
    const onFocus = () => windowFocused(id);
    const onGone = () => {
      if (!closingOurselves) windowClosed(id);
    };
    win.addEventListener('focus', onFocus);
    win.addEventListener('pagehide', onGone);
    auxWindows.setHandle(id, win);
    setMounted({ win, name, root, layer });
    const stopReveal = revealWhenDrawn(win, name, id);

    return () => {
      closingOurselves = true;
      stopReveal();
      win.removeEventListener('focus', onFocus);
      win.removeEventListener('pagehide', onGone);
      prepared.dispose();
      setMounted(null);
      if (!win.closed) win.close();
    };
    // 一扇窗一生只开一次;装的东西换了(看图在同一扇里换一张)不重开。
  }, [id]);
  // Closed: off the screen first, then torn down (the frame leaves when `closed` drops it from the store).
  const closing = auxWindows.closing.has(id);
  useEffect(() => {
    if (!closing) return;
    const ipc = desktopIpc();
    if (!ipc || !mounted || mounted.win.closed) {
      auxWindows.closed(id);
      return;
    }
    void ipc.invoke(AUX_WINDOW_HIDE, mounted.name)
      .catch((error: unknown) => log.warn('[aux-window] the window could not be hidden before closing', { id, error }))
      .finally(() => auxWindows.closed(id));
  }, [closing, id, mounted]);
  // 看图在已开的那扇里换一张:按新图的比例重新摆。
  const bounds = aux.bounds;
  useEffect(() => {
    if (mounted && bounds) placeWindow(mounted.win, bounds, undefined);
  }, [mounted, bounds]);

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
      ) : aux.content.kind === 'image' ? (
        // The viewer (the shell's ImagePreviewProvider) draws itself into this window and says when it is drawn.
        <div className="h-full w-full" data-aux-window={id} />
      ) : (
        <AuxAppPage windowId={id} tabKind={aux.content.tabKind} />
      )}
    </UiPortalContainerProvider>,
    mounted.root
  );
});

/** 窗里的东西画好了才露出来,最多等这么久(一直没报画好:照样露出来,记一条警告 —— ❌ 双击了却什么窗都没有)。 */
const REVEAL_BOUND_MS = 1500;

/**
 * 窗是藏着建的(electron/aux-window.ts `show: false`):等窗里的东西报画好了(各页自己报 auxWindows.markDrawn ——
 * 对话等格子里有了对话,看图等图解出来),再过两帧,请主进程露出来(AUX_WINDOW_SHOW)。
 * 露出来就是一扇画好的窗,❌ 一扇空白窗再等内容(轻窗基线 12-02:Mac 白约 100 ms、Windows 约 630 ms)。
 * 没有桌面主进程(网页版的窗是浏览器开的,本来就露着):照旧给它焦点。
 */
function revealWhenDrawn(win: Window, name: string, id: string): () => void {
  const ipc = desktopIpc();
  if (!ipc) {
    win.focus();
    return () => {};
  }
  const show = () => {
    if (!win.closed) void ipc.invoke(AUX_WINDOW_SHOW, name);
  };
  const bound = setTimeout(() => {
    drawn.cancel();
    log.warn('[aux-window] shown before its content was drawn', { name, boundMs: REVEAL_BOUND_MS });
    show();
  }, REVEAL_BOUND_MS);
  const drawn = when(() => auxWindows.windows.get(id)?.drawn === true);
  void drawn.then(() => {
    clearTimeout(bound);
    // Two frames in that window: its first frame with the content is painted before it shows.
    win.requestAnimationFrame(() => win.requestAnimationFrame(show));
  }, () => {});
  return () => {
    clearTimeout(bound);
    drawn.cancel();
  };
}

/** 窗里的页画出来了(它的界面在这一棵树里,提交即画好):报给窗,藏着的窗可以露出来了。 */
function useMarkDrawn(windowId: string): void {
  useEffect(() => auxWindows.markDrawn(windowId), [windowId]);
}

function useWindowTitle(aux: AuxWindow): string {
  // 一枚页签的窗:标题是它那条会话(页签自己的名字由各类页签各自画,窗口标题认会话就够分清)。
  if (aux.content.kind === 'session' || aux.content.kind === 'tab') {
    const { sessionId } = aux.content;
    return sessionRegistry.get(sessionId)?.sessions.get(sessionId)?.data.title ?? '';
  }
  // 一个对话,或它的一枚页签:标题是那个对话。
  if (aux.content.kind === 'chat' || aux.content.kind === 'chat-tab') return readChatSummary(aux.content.chatId)?.name ?? '';
  if (aux.content.kind === 'image') return aux.content.title;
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
  useMarkDrawn(windowId);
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
          {/* Its home's column (the group it lives in), as a task's block on the screen has it (home-column @@@window-home). */}
          <BlockHomeColumn blockId={windowPlace(windowId)} content={{ kind: 'session', projectId, sessionId }}>
            <sessionView.WrapView projectId={projectId} sessionId={sessionId}>
              <WorkspaceContentLayout titlebarSlot={<ShellTitlebarDragRegion />} mainPanel={<sessionView.MainPanel />} />
            </sessionView.WrapView>
          </BlockHomeColumn>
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
  // Drawn once the shell has portalled the conversation into its slot (another React tree, so it comes after this page).
  const page = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = page.current;
    if (!element) return;
    const filled = () => (element.querySelector('[data-chat-slot]')?.childElementCount ?? 0) > 0;
    if (filled()) {
      auxWindows.markDrawn(windowId);
      return;
    }
    const observer = new MutationObserver(() => {
      if (!filled()) return;
      observer.disconnect();
      auxWindows.markDrawn(windowId);
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [windowId]);
  const focused = auxWindows.focusedWindowId === windowId;
  const place = useMemo<ScreenBlockPlace>(
    () => ({ blockId: null, focused, multi: false, windowId }),
    [focused, windowId]
  );
  return (
    <div ref={page} className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground" data-aux-window={windowId}>
      <ShellTitlebarDragRegion />
      {/* A window of its own is its own screen: shown whatever the main window hides. */}
      <SurfaceShownContext.Provider value={true}>
        <ScreenBlockContext.Provider value={place}>
          {/* Its home's column, as a block on the screen has it (home-column @@@window-home). */}
          <BlockHomeColumn blockId={windowPlace(windowId)} content={{ kind: 'chat', chatId }}>
            <ChatBlock chatId={chatId} />
          </BlockHomeColumn>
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
  useMarkDrawn(windowId);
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
  const tabId = `window:${windowId}`;
  const { contribution, label, tooltip, unknown, failed, retry } = useAppPageTab(extensionSurfaceStore.said(null, tabId), tabKind);
  // The window is this page's tab: closing it closes the page, as closing a tab does.
  useEffect(() => () => extensionViewStore.closeSlot(null, tabId), [tabId]);
  useMarkDrawn(windowId);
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
        // A slot like any other: the App's page is drawn in this window's own layer (extension-view-layer @@@page-window).
        <div className="flex min-h-0 flex-1 flex-col">
          <ExtensionSharedSlot tabKind={tabKind} tabId={tabId} />
        </div>
      ) : failed ? <ReadFailedLine className="p-3" message={messageForUser(failed)} onRetry={retry} />
        : contribution === null ? <Unknown className="block h-auto w-full min-h-0 flex-1 rounded-none" /> : null}
    </div>
  );
});

