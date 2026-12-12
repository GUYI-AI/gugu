import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { readPaneWidth, writePaneWidth } from '@/lib/paneWidth';
import { readableTopic } from '@/lib/readableTopic';
import { useReplica } from '@/lib/replica';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { sessionView } from '@renderer/features/sessions/view';
import { HomeColumnBody } from '@renderer/features/sidebar/inner-sidebar';
import { FoldThisColumn } from '@renderer/features/sidebar/inner-sidebar-fold';
import { InnerSidebarFoldButton } from '@renderer/features/sidebar/inner-sidebar-parts';
import { homeRoomOfContent } from '@renderer/features/sidebar/inner-sidebar-scope';
import { ShellTitlebarDragRegion } from '@renderer/lib/components/titlebar/shell-titlebar';
import { INNER_SIDEBAR_MIN_WIDTH_PX, INNER_SIDEBAR_PANE, innerSidebarMaxWidth, innerSidebarShownWidth } from '@renderer/lib/layout/layout-provider';
import { PanelResizeHandle } from '@renderer/lib/layout/panel-resize-handle';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { auxWindows, isBlockWindow, type AuxWindow } from './aux-windows';
import { ScreenBlockContext, type ScreenBlockPlace } from './screen-block-context';
import { ChatBlock } from './screen-frame';
import { auxLeadingReserve, auxSidebarRestorePosition } from './aux-window-chrome';

/** The window's entry owns its conversation list, even while a topic or agent replaces its message area. */
export const AuxConversationPage = observer(function AuxConversationPage({ window: aux }: { window: AuxWindow }) {
  const { id: windowId, content, entry } = aux;
  const { translate } = useSessionMessages();
  const summaries = useChatSummaries();
  const entryChat = entry.kind === 'chat' ? entry.chatId : null;
  useReplica(readableTopic, entryChat && !summaries.has(entryChat) ? [entryChat] : null);
  const home = homeRoomOfContent(isBlockWindow(entry) ? entry : undefined, summaries, (id) => readableTopic.peekValue(id)?.source_chat_id ?? null);
  const focused = auxWindows.focusedWindowId === windowId;
  const place = useMemo<ScreenBlockPlace>(() => ({ blockId: null, focused, multi: false, windowId }), [focused, windowId]);
  const [folded, setFolded] = useState(false);
  const fold = useCallback(() => setFolded(true), []);
  const [chosenWidth, setChosenWidth] = useState(() => readPaneWidth(INNER_SIDEBAR_PANE));
  const [hostWidth, setHostWidth] = useState<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const measure = () => setHostWidth(element.clientWidth || null);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const width = innerSidebarShownWidth(chosenWidth, hostWidth);
  const shown = home !== null && !folded;
  // A chat is drawn by the shell's portal; a session is committed in this tree.
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const filled = () => content.kind === 'session' || (element.querySelector('[data-chat-slot]')?.childElementCount ?? 0) > 0;
    if (filled()) { auxWindows.markDrawn(windowId); return; }
    const observer = new MutationObserver(() => {
      if (filled()) { observer.disconnect(); auxWindows.markDrawn(windowId); }
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [windowId, content.kind]);
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground" data-aux-window={windowId}>
      <ShellTitlebarDragRegion />
      <SurfaceShownContext.Provider value={true}>
        <ScreenBlockContext.Provider value={place}>
          <div ref={body} className="relative flex min-h-0 min-w-0 flex-1" data-aux-home={home?.chatId}>
            {home ? (
              <div className="relative shrink-0" style={{ width: shown ? width : 0 }}>
                <div className={`h-full overflow-hidden ${auxLeadingReserve() ? 'pt-10' : ''}`} style={{ width: shown ? width : 0 }}>
                  <FoldThisColumn.Provider value={fold}>
                    <HomeColumnBody home={home} place={`window:${windowId}`} active={content.kind === 'chat' && content.chatId === home.chatId} />
                  </FoldThisColumn.Provider>
                </div>
                {shown ? <PanelResizeHandle
                  ariaLabel={translate('session.resizeInnerSidebar')}
                  getSize={() => width}
                  minSize={INNER_SIDEBAR_MIN_WIDTH_PX}
                  maxSize={() => innerSidebarMaxWidth(hostWidth)}
                  onSize={setChosenWidth}
                  onSizeCommit={(size) => { setChosenWidth(size); writePaneWidth(INNER_SIDEBAR_PANE, size); }}
                /> : null}
              </div>
            ) : null}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-inner-column={shown ? '' : undefined}>
              {content.kind === 'session' ? (
                <sessionView.WrapView projectId={content.projectId} sessionId={content.sessionId}>
                  <sessionView.MainPanel />
                </sessionView.WrapView>
              ) : content.kind === 'chat' ? <ChatBlock chatId={content.chatId} /> : null}
            </div>
          </div>
        </ScreenBlockContext.Provider>
      </SurfaceShownContext.Provider>
      {home && folded ? <div className="absolute top-1 z-[var(--z-overlay-local)] [-webkit-app-region:no-drag]" style={auxSidebarRestorePosition(entryChat === home.chatId)}><InnerSidebarFoldButton open={false} onClick={() => setFolded(false)} /></div> : null}
    </div>
  );
});
