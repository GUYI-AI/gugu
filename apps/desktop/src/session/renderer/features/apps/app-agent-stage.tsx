import { observable, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { isElementVisible } from '@/lib/elementVisibility';
import { usePrivateChatFolderChat } from '@/lib/sessionConversation';
import { ClaimedPage } from '@/components/appSlot/ClaimedPage';
import { AppSharedSlot } from './app-shared-slot';
import { AppTabPane } from './app-tab-pane';
import { appViewStore } from './app-view-store';
import { parseExtensionTabKind } from '@shared/extensions/manifest';

/** An App tab's place, as its own pane would draw it. */
export interface StagedAppTab {
  tabKind: string;
  /** What its page is bound as: the tab's id, or a chat panel's slot. */
  slot: string;
  sessionId?: string;
  chatId?: string;
  itemId?: string;
  filePath?: string;
  byHost?: boolean;
  phone?: boolean;
  perSession?: boolean;
}

const staged = observable.map<string, StagedAppTab>({}, { deep: false });
const keyOf = (tab: StagedAppTab) => `${tab.sessionId ?? ''}\u0000${tab.slot}`;

/** Already drawn where its person looks. */
function onScreen({ sessionId, slot }: StagedAppTab): boolean {
  const page = appViewStore.pageOfSlot(sessionId ?? null, slot);
  if (page && appViewStore.claims.has(page)) return true;
  return [...document.querySelectorAll('[data-app-tab-pane]')].some((pane) => pane.getAttribute('data-app-tab-pane') === slot && isElementVisible(pane));
}

/** Draw this tab's page for the agent working it while another tab or conversation is in front; its person's view stays. */
export function stageAppTab(tab: StagedAppTab): void {
  if (!onScreen(tab)) runInAction(() => staged.set(keyOf(tab), tab));
}

export function unstageAppTab(tab: StagedAppTab): void {
  runInAction(() => staged.delete(keyOf(tab)));
}

/** Main reads which folder a chat has; an agent's private chat has its agent's, known here (`GroupTabContent`). */
function StagedChatPage({ tabKind, slot, chatId, itemId }: StagedAppTab & { chatId: string }) {
  return <ClaimedPage kind={tabKind} slotId={slot} chatId={chatId} resourceChat={usePrivateChatFolderChat(chatId) ?? undefined} itemId={itemId} />;
}

/**
 * @@@agent-stage - the places of those tabs: under everything and all but clear, so nobody sees or clicks them, yet drawn
 * (a page that is hidden, or at opacity 0, draws no picture). A page that its own tab also claims goes back to that tab.
 */
export const AppAgentStage = observer(function AppAgentStage() {
  return <>{[...staged].map(([key, { tabKind, slot, sessionId, chatId, itemId, filePath, byHost, phone, perSession }]) => (
    <div key={key} data-agent-stage="" aria-hidden inert className="pointer-events-none absolute inset-y-0 left-0 -z-10 opacity-1" style={{ width: phone ? 412 : 640 }}>
      {filePath || phone
        ? <AppTabPane extensionId={parseExtensionTabKind(tabKind)!.extensionId} tabKind={tabKind} sessionId={sessionId ?? null} tabId={slot} filePath={filePath} byHost={byHost} />
        : chatId
          ? <StagedChatPage tabKind={tabKind} slot={slot} chatId={chatId} itemId={itemId} />
          : <AppSharedSlot tabKind={tabKind} sessionId={sessionId} tabId={slot} perSession={perSession} />}
    </div>
  ))}</>;
});
