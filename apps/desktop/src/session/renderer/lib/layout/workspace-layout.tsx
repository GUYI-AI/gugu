import { readShellSlots } from '@/lib/shellSlots';
import { type ReactNode, useCallback, useId, useLayoutEffect, useState } from 'react';
import { ShellSidebarToggle } from '@renderer/lib/components/titlebar/shell-titlebar';
import { useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import { SIDEBAR_MIN_WIDTH_PX } from '@renderer/lib/layout/layout-provider';
import { PanelSlot } from '@renderer/lib/layout/panel-slot';
import { PanelResizeDragGuard, PanelResizeHandle } from '@renderer/lib/layout/panel-resize-handle';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import './workspace-surface.css';

/** 侧栏最宽不超过会话页宽度的这个比例 —— 窗口小的时候 520px 会把主区挤没。 */
const SIDEBAR_MAX_SHARE = 0.4;

const panelSlot = (element: HTMLDivElement | null) => { readShellSlots()?.setSlot('workspace-panel', element); };

interface WorkspaceLayoutProps {
  leftSidebar: ReactNode;
  mainContent: ReactNode;
}

/**
 * 侧栏折不折只由用户说了算(顶栏按钮 / 快捷键 / 拖分隔条)。
 *
 * #3904 曾加过一条「窄宽度自动让位」:会话页下量到分栏组宽度不够就替用户把左侧栏折起来。
 * owner 2026-09-05 推翻:「新会话创建之后左侧栏就折叠,这个不好,别折叠啊」。这条规则从来没进
 * behavior spec,是实现侧自己加的 —— 它连同它的两条放大器(量到的不是窗口宽、折了回不来)
 * 一起在那次删掉了,别再以任何形式加回来。
 *
 * ## 这一层的几何
 *
 * 一条 flex 行:列表一格,正文吃剩下的(flex-1)。两者是同一条 PanelTrack(panel-track.ts):格子去哪由
 * layout-provider 推出,怎么动只由 track 定 —— 每一帧都按画出来的尺寸真排版,正文跟着让。
 *
 * #2548 the list collapses to a rail of its avatars (SIDEBAR_RAIL_PX) and is always there. Its content layer keeps the
 * list's width through a fold and is clipped at the drawn edge (@@@list-clip below).
 */
export function WorkspaceLayout({ leftSidebar, mainContent }: WorkspaceLayoutProps) {
  const { translate } = useSessionMessages();
  const {
    track,
    workspaceRootRef,
    setWorkspaceWidth,
    setLeftWidth,
    toggleLeft,
    dragLeftEdge,
    releaseLeftEdge,
  } = useWorkspaceLayoutContext();
  const [isResizing, setIsResizing] = useState(false);
  // the handles' anchors, which their drag guards are placed by: one per layout
  const edges = `--edge-${useId().replace(/[^\w-]/g, '')}`;

  // The row's width: the track gives the page the rest and tells it where it will rest (panelRest).
  useLayoutEffect(() => {
    const root = workspaceRootRef.current;
    if (!root) return;
    const measure = () => setWorkspaceWidth(root.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [workspaceRootRef, setWorkspaceWidth]);
  const fillRef = useCallback((element: HTMLDivElement | null) => { track.attachFill(element); }, [track]);
  const maxSidebarWidth = () => {
    const rootWidth = workspaceRootRef.current?.clientWidth ?? 0;
    return rootWidth > 0 ? rootWidth * SIDEBAR_MAX_SHARE : Number.POSITIVE_INFINITY;
  };
  return (
    <div
      ref={workspaceRootRef}
      className="relative flex h-full w-full overflow-clip"
      data-workspace-shell=""
    >
      {/* @@@list-clip - the list and the page are one PanelTrack (panel-track.ts): in every frame of a
          fold each is laid out at the size it is drawn at, and the page takes the rest. The list keeps its width through the
          fold and is clipped at its drawn edge (its text fades, left-sidebar); it lands on the rail's width with the rows'
          rail layout. */}
      {/* #2548 a sidebar that collapses to a rail keeps its edge: dragging the rail's edge opens it. The handle is the
          slot's edge: where the list is drawn in every frame. */}
      <PanelSlot track={track} id="list" className="z-40" edge={
        <PanelResizeHandle
          ariaLabel={translate('session.resizeSidebar')}
          isSidebar
          hitWidth={8}
          anchor={`${edges}-list`}
          className="z-[var(--z-sidebar-resize)]"
          // A drag starts from where the edge is now (the rail, or mid-animation).
          getSize={() => track.drawn('list')}
          minSize={SIDEBAR_MIN_WIDTH_PX}
          maxSize={maxSidebarWidth}
          onSize={(size) => setLeftWidth(size)}
          onSizeCommit={(size) => setLeftWidth(size, { persist: true })}
          onToggle={toggleLeft}
          onDraggingChange={setIsResizing}
          // #2548 the whole sidebar follows the pointer (text fading with it) and snaps to the nearer state on release
          // (mock v18 拖边缘), ❌ the half-the-minimum threshold that collapsed it mid-drag.
          follow={{ onMove: (raw) => dragLeftEdge(raw, maxSidebarWidth()), onRelease: releaseLeftEdge }}
        />
      }>
        <div
          data-workspace-left-panel=""
          className={cn(
            'absolute inset-0 bg-background-tertiary',
            // 拖分隔条时别让指针顺手把侧栏里的文字选中 —— 与工作区面板同一处方。
            isResizing && 'select-none'
          )}
        >
          {leftSidebar}
        </div>
      </PanelSlot>
      <div
        ref={fillRef}
        tabIndex={-1}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        data-workspace-content-surface=""
        data-panel-fill=""
      >
        {mainContent}
        <div ref={panelSlot} className="contents" />
      </div>
      <PanelResizeDragGuard anchor={`${edges}-list`} />
      {isResizing && (
        // Keep the pointer in the renderer across native window-drag regions until release.
        <div aria-hidden className="absolute inset-0 z-[var(--z-sidebar-resize)] cursor-col-resize [-webkit-app-region:no-drag]" />
      )}
      {/* 左侧栏开关的控制器(快捷键、「消息」再点一下都走它);按钮本身 #2548 起在一张表侧栏的头一行。 */}
      <ShellSidebarToggle />
    </div>
  );
}

interface WorkspaceContentLayoutProps {
  titlebarSlot: ReactNode;
  mainPanel: ReactNode;
}

export function WorkspaceContentLayout({ titlebarSlot, mainPanel }: WorkspaceContentLayoutProps) {
  return (
    <div className="relative flex h-full flex-col bg-[var(--screen-ground,var(--color-background))] text-foreground" data-workspace-content-page="">
      {titlebarSlot}
      <div className="flex-1 overflow-hidden">
        <div className="flex h-full flex-col overflow-hidden">{mainPanel}</div>
      </div>
    </div>
  );
}
