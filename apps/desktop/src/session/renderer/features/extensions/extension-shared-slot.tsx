import { useContext, useLayoutEffect, useRef } from 'react';
import { PaneContext } from '@renderer/features/tabs/pane-context';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { AppPeekSlot } from '@/components/appSlot/AppPeekSlot';
import { ExtensionTabToolbar } from './extension-tab-toolbar';
import { extensionViewStore, type ExtensionViewClaim } from './extension-view-store';
import { useSessionConversation, useSessionProjectChat } from '@/lib/sessionConversation';
import { parseExtensionTabKind } from '@shared/extensions/manifest';
import { WORKSPACE_APP_ID } from '@shared/extensions/app-runtime-protocol';

type ExtensionSlotLocation = Pick<ExtensionViewClaim, 'sessionId' | 'chatId' | 'conversation' | 'resourceChat' | 'itemId' | 'perSession'>;

function extensionSlotLocation({ sessionId, chatId, conversation, resourceChat, itemId, perSession }: ExtensionSlotLocation): ExtensionSlotLocation {
  const slotConversation = conversation ?? resourceChat;
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(chatId ? { chatId } : {}),
    ...(slotConversation ? { conversation: slotConversation } : {}),
    ...(resourceChat ? { resourceChat } : {}),
    ...(itemId ? { itemId } : {}),
    ...(perSession ? { perSession } : {}),
  };
}

/**
 * 常驻扩展在一条会话页里的那一格:**只是一个位置**,页不在这里。
 *
 * 页在根层(extension-view-layer),整个 app 一张;这里挂上时把自己登记成它的落点,
 * 卸下时释放。切会话 = 旧会话的格卸下、新会话的格挂上,页跟着挪过去,不重建、不闪。
 * 工具栏仍由宿主在这里画 —— 它是这一格的家具,按下去的命令经登记表找到那张页。
 */
export function ExtensionSharedSlot({
  tabKind,
  sessionId,
  chatId,
  itemId,
  tabId,
  perSession = false,
  viewState,
  navigation,
}: {
  tabKind: string;
  /** Absent: the slot is in no session (the rail's App page before any session is looked at). */
  sessionId?: string;
  /** A chat owns its own resident page, independently of task placement. */
  chatId?: string;
  /** The chat file it was opened for: a page made for that file (a chat's file in a block of its own). */
  itemId?: string;
  tabId: string;
  /** The tab is one per task (manifest `perSession`): this slot holds that task's own page, not the App's one page. */
  perSession?: boolean;
  viewState?: Record<string, unknown>;
  navigation?: { canBack: boolean; canForward: boolean; backToConversation?: boolean };
}) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const pane = useContext(PaneContext)?.pane;
  // A retained session page that is hidden keeps this slot mounted, but must not hold the App page: the
  // root layer only re-places it on a claim change, so a hidden claim would leave it drawn over the
  // session now shown. Claim while shown, release when hidden — the page itself stays in the root layer.
  const shown = useContext(SurfaceShownContext);
  // A session's slot is in the person's private chat with its agent (`AppWhere`); a chat's slot is in its chat.
  const conversation = useSessionConversation(chatId ? null : sessionId) ?? undefined;
  const resourceChat = useSessionProjectChat(!chatId && parseExtensionTabKind(tabKind)?.extensionId === WORKSPACE_APP_ID ? sessionId : null) ?? undefined;

  // Where it is, and nothing else: the session's own facts (its agent, project, working copy) are main's to read
  // (真源原则 13), and what is on screen is `getAppState()`'s.
  useLayoutEffect(() => {
    const element = slotRef.current;
    if (!element || !shown) return;
    const token = extensionViewStore.claim(tabKind, {
      ...extensionSlotLocation({ sessionId, chatId, conversation, resourceChat, itemId, perSession }),
      tabId,
      viewState,
      navigation,
      element,
      focusContent: pane ? () => pane.focusActiveContent() : undefined,
    });
    return () => extensionViewStore.release(tabKind, token);
  }, [tabKind, sessionId, chatId, conversation, resourceChat, itemId, tabId, shown, perSession, viewState, pane, navigation?.canBack, navigation?.canForward, navigation?.backToConversation]);

  return (
    <div className="flex h-full w-full flex-col">
      <ExtensionTabToolbar tabKind={tabKind} sessionId={sessionId ?? null} tabId={tabId} />
      {/* What the page opens beside it (G1) goes in this slot too: side by side, or over it when narrow. */}
      <AppPeekSlot sessionId={sessionId ?? null} tabId={tabId}>
        {/* The page takes this box's corners too (page-corners.ts): a place that rounds it rounds the page. */}
        <div ref={slotRef} className="min-h-0 flex-1 bg-background" data-extension-slot="" />
      </AppPeekSlot>
    </div>
  );
}
