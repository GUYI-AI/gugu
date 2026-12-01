import { DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { observer } from 'mobx-react-lite';
import type { ReactNode } from 'react';
import { auxLeadingReserve, PutBackButton } from '@renderer/app/aux-window-chrome';
import { auxWindows } from '@renderer/app/aux-windows';
import { PaneContent } from '@renderer/features/tabs/pane-content';
import { PaneProvider } from '@renderer/features/tabs/pane-context';
import { tabDropTarget } from '@renderer/features/tabs/tab-bar/tab-motion';
import { TabDragOverlay } from '@renderer/features/tabs/tab-bar/tab-drag-preview';
import { PaneLayoutProvider } from '@renderer/features/tabs/pane-layout-context';
import type { PaneLayoutStore } from '@renderer/features/tabs/pane-layout-store';
import { ShellTitlebarDragRegion } from '@renderer/lib/components/titlebar/shell-titlebar';
import { SessionContentGate } from '../main-panel';
import { useSessionViewContext, useWorkspaceViewModel } from '../session-view-context';
import { DesktopLiveWindowHeader } from '../../live-window/DesktopLiveWindowHeader';
import { TabBarActionRow } from '../titlebar-actions';
import { SessionMachineStatus } from './session-machine-status';

/**
 * 单独成窗的一枚页签(spec session-page「一屏几块」:拖到窗口外 = 单独成窗,一枚页签也行):窗里一条页签条只有它,
 * 右端「放回咕咕」,下面是它的内容 —— 和它在会话页一格里时是同一个东西(终端还是那个进程)。
 * 页签条就是标题栏(mac 让开红绿灯)。✕ 掉它 = 关掉这枚页签,窗跟着关。
 * 会话没 ready(被闲置回收、正在重新准备)时窗里和会话页一样画那一档的屏,见 SessionContentGate。
 */
export const WindowTabPane = observer(function WindowTabPane({ windowId, paneId }: { windowId: string; paneId: string }) {
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground" data-aux-window={windowId}>
      <ShellTitlebarDragRegion />
      <SessionContentGate>
        <SessionWindowTabPane windowId={windowId} paneId={paneId} />
      </SessionContentGate>
    </div>
  );
});

const SessionWindowTabPane = observer(function SessionWindowTabPane({ windowId, paneId }: { windowId: string; paneId: string }) {
  const { projectId, workspaceId } = useSessionViewContext();
  const { paneLayout } = useWorkspaceViewModel();
  const active = paneLayout.windowPanes.get(paneId)?.pane.activeEntry;
  const sessionId = active && (active.kind === 'session' || active.kind === 'acp-chat') ? (active.state as { sessionId: string }).sessionId : undefined;
  return <WindowTabPaneContent windowId={windowId} paneId={paneId} paneLayout={paneLayout} status={<><SessionMachineStatus /><DesktopLiveWindowHeader projectId={projectId} sessionId={sessionId} /></>} conversationsOnly={!workspaceId} />;
});

/** The window's strip and its one tab, from whichever strip it came out of (a task's, a chat's). */
export const WindowTabPaneContent = observer(function WindowTabPaneContent({ windowId, paneId, paneLayout, status, conversationsOnly }: { windowId: string; paneId: string; paneLayout: PaneLayoutStore; /** The session's machine state (session tabs only). */ status?: ReactNode; conversationsOnly?: boolean }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const group = paneLayout.windowPanes.get(paneId);
  if (!group) return null;
  const focused = auxWindows.focusedWindowId === windowId;

  // 窗里只有这一格:拖页签只在这条页签条里换顺序。
  const handleDragEnd = (event: DragEndEvent) => {
    const over = tabDropTarget(event);
    if (!over) return;
    const order = group.pane.tabOrder;
    const from = order.indexOf(String(event.active.id));
    const to = order.indexOf(over);
    if (from !== -1 && to !== -1 && from !== to) group.pane.reorderTabs(from, to);
  };

  return (
    <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
      <PaneProvider group={group} isFocusedPane={focused}>
        <div className="h-full min-h-0 min-w-0" data-window-tab-pane={paneId}>
          <PaneContent
            leadingReservePx={auxLeadingReserve()}
            conversationsOnly={conversationsOnly}
            actionsSlot={
              <TabBarActionRow>
                {status}
                <PutBackButton windowId={windowId} />
              </TabBarActionRow>
            }
          />
        </div>
      </PaneProvider>
      <PaneLayoutProvider paneLayout={paneLayout}><TabDragOverlay /></PaneLayoutProvider>
    </DndContext>
  );
});
