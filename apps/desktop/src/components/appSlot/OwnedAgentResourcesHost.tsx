import { i18n } from '@/i18n/runtime'
import { useCallback, useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { observer } from 'mobx-react-lite'
import { readShellSlots } from '@/lib/shellSlots'
import { readChatSummary } from '@/lib/chatSummariesBridge'
import { agentConversationOf } from '@/lib/ownedAgentConversation'
import { ownedAgentResourceSlotKey, ownedAgentResourceHost, canTakeOwnedAgentResource, hostOwnedAgentResources, OWNED_AGENT_RESOURCE_HOST_REQUEST, clearOwnedAgentResources, useOwnedAgentResourceHosts, type OwnedAgentResourceHost } from '@/lib/ownedAgentResources'
import { panelTabsOf, panelTabOf, openPanelItem, closeChatTab, askedOnSessionPage, type ChatPanelTab } from '@/session/renderer/features/chats/chat-tabs/chat-layouts'
import { installOwnedAgentResourceTabs } from '@/lib/ownedAgentResources'
import { readSessionpageViewRequestBridge } from '@/lib/sessionpageViewRequestBridge'
import { GroupTabContent } from './GroupTabContent'
import { ChatTabPage } from './ChatTabHosts'
import { portalToPaneSlot } from './paneSlotPortal'
import { RightPanel } from '../chat/RightPanel'
import { useChatOpener } from './useChatOpener'
import { useAgentFolderChat } from '@/lib/sessionConversation'
import { PaneContext, PaneValueProvider } from '@renderer/features/tabs/pane-context'
import { getSessionView } from '@/session/renderer/features/sessions/stores/session-selectors'

installOwnedAgentResourceTabs({ read: panelTabOf, open: openPanelItem, close: closeChatTab })

/** Resource hosts live independently of the retired owned-agent IM message list. */
export function OwnedAgentResourcesHost({ ownerId, mobile = false }: { ownerId: string; mobile?: boolean }) {
  const hosts = useOwnedAgentResourceHosts()
  useEffect(() => {
    const restore = (event: Event) => {
      const target = (event as CustomEvent<OwnedAgentResourceHost>).detail
      // A restored resource tab gets its host again: the private chat with an own agent, or a chat with no peer (a group
      // or topic) whose file a session page opened beside itself (`SessionClickPlace`).
      const summary = target ? readChatSummary(target.chatId) : undefined
      if (target && summary && !ownedAgentResourceHost(ownerId, target.chatId) && (!summary.peerUserId || agentConversationOf(summary.kind, summary.peerUserId))) hostOwnedAgentResources(ownerId, target.chatId, target)
    }
    window.addEventListener(OWNED_AGENT_RESOURCE_HOST_REQUEST, restore)
    return () => { window.removeEventListener(OWNED_AGENT_RESOURCE_HOST_REQUEST, restore); clearOwnedAgentResources(ownerId) }
  }, [ownerId])
  return <>{hosts.filter(host => host.ownerId === ownerId).map(host => <ResourceHost key={host.chatId} {...host} mobile={mobile} />)}</>
}

function ResourceHost({ ownerId, chatId, projectId, sessionId, mobile }: OwnedAgentResourceHost & { mobile: boolean }) {
  const show = useCallback((chatId: string, tabId: string) => {
    const target = ownedAgentResourceHost(ownerId, chatId)
    const open = readSessionpageViewRequestBridge()?.openChatResource
    if (!open || !target) throw new Error(i18n.t('shell.errors.taskBridgeUnavailable', { ns: 'main' }))
    return open({ projectId: target.projectId, sessionId: target.sessionId, chatId, sourceTabId: tabId })
  }, [ownerId])
  // The phone's task page has no panes: the file is a page over it, as over a chat (ChatAreaPanel).
  // Its files are the agent's folder's (`agentFolderChat`: its birth group's, else this private chat's).
  const folderChat = useAgentFolderChat(sessionId) ?? chatId
  // Asked on a session page: only that page's host takes it — the host as it is now (`ownedAgentResourceHost`), ❌ this
  // render's props: a click on another page moves the host and asks in the same breath, before this re-renders.
  const opener = useChatOpener(chatId, mobile ? undefined : show, (ask) => {
    const asked = askedOnSessionPage(ask)
    const host = ownedAgentResourceHost(ownerId, chatId)
    return canTakeOwnedAgentResource(ownerId, chatId) && (!asked || (host?.projectId === asked.projectId && host.sessionId === asked.sessionId))
  }, folderChat)
  if (mobile) return <>
    {opener.overlay}
    <ChatTabPage chatId={chatId} info={() => null} panel={tab =>
      <RightPanel><GroupTabContent chatId={chatId} tabId={tab.tabId} item={tab.item} tabbed={false} mobile visible onOpenWith={opener.openWith} /></RightPanel>
    } />
  </>
  return <>
    {opener.overlay}
    <ResourcePortals chatId={chatId} projectId={projectId} sessionId={sessionId} panel={tab =>
      <GroupTabContent chatId={chatId} tabId={tab.tabId} item={tab.item} tabbed inWindow={readShellSlots()?.getSlots().get(ownedAgentResourceSlotKey(chatId, tab.tabId))?.ownerDocument !== document} mobile={false} visible={tab.shown} onOpenWith={opener.openWith} />
    } />
  </>
}

const EMPTY_SLOTS: ReadonlyMap<string, HTMLElement> = new Map()
/** Legacy chat blocks may still be restoring; they must not replace this native resource's slot. */
const ResourcePortals = observer(function ResourcePortals({ chatId, projectId, sessionId, panel }: { chatId: string; projectId: string; sessionId: string; panel: (tab: ChatPanelTab) => ReactNode }) {
  const slots = readShellSlots()
  const entries = useSyncExternalStore(listener => slots?.subscribeSlots(listener) ?? (() => undefined), () => slots?.getSlots() ?? EMPTY_SLOTS)
  return <>{panelTabsOf(chatId).map(tab => {
    const element = entries.get(ownedAgentResourceSlotKey(chatId, tab.tabId))
    const layout = getSessionView(projectId, sessionId)?.paneLayout
    const owner = [...(layout?.groups ?? []), ...(layout?.windowPanes.values() ?? [])].find(({ pane }) => [...pane.entries.values()].some(entry => entry.kind === 'chat-resource' && (entry.state as { chatId?: string; sourceTabId?: string }).chatId === chatId && (entry.state as { sourceTabId?: string }).sourceTabId === tab.tabId))
    return element ? portalToPaneSlot(owner ? <PaneValueProvider pane={owner.pane} paneId={owner.paneId} isFocusedPane={layout?.activePaneId === owner.paneId}>{panel(tab)}</PaneValueProvider> : <PaneContext.Provider value={null}>{panel(tab)}</PaneContext.Provider>, element, tab.tabId) : null
  })}</>
})
