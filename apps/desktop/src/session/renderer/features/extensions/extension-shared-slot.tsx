import { useContext, useLayoutEffect, useRef } from 'react';
import { PaneContext } from '@renderer/features/tabs/pane-context';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { AppPeekSlot } from '@/components/appSlot/AppPeekSlot';
import { ExtensionTabToolbar } from './extension-tab-toolbar';
import { extensionViewStore } from './extension-view-store';
import { useSessionConversation, useSessionProjectChat } from '@/lib/sessionConversation';
import { parseExtensionTabKind } from '@shared/extensions/manifest';
import { WORKSPACE_APP_ID } from '@shared/extensions/app-runtime-protocol';

/** The App page stays in the root layer. This slot claims its visible placement and renders its toolbar. */
export function ExtensionSharedSlot({
  tabKind, tabId, sessionId, chatId, itemId,
  perSession = false, viewState, navigation,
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
  // A retained but hidden slot releases its claim so the visible session can take the page.
  const shown = useContext(SurfaceShownContext);
  // A session's slot is in the person's private chat with its agent (`AppWhere`); a chat's slot is in its chat.
  const conversation = useSessionConversation(chatId ? null : sessionId) ?? undefined;
  const resourceChat = useSessionProjectChat(!chatId && parseExtensionTabKind(tabKind)?.extensionId === WORKSPACE_APP_ID ? sessionId : null) ?? undefined;

  useLayoutEffect(() => {
    const element = slotRef.current;
    if (!element || !shown) return;
    const boundChat = conversation ?? resourceChat;
    const token = extensionViewStore.claim(tabKind, {
      ...(sessionId ? { sessionId } : {}),
      ...(chatId ? { chatId } : {}),
      ...(boundChat ? { conversation: boundChat } : {}),
      ...(resourceChat ? { resourceChat } : {}),
      ...(itemId ? { itemId } : {}),
      ...(perSession ? { perSession } : {}),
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
