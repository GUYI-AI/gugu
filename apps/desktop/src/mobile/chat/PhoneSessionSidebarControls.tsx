import { useState, type ReactNode } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from '@/lib/icons'
import { PhoneAgentsGlyph, PhoneTopicsGlyph } from '../composer/PhoneSessionGlyphs'
import { GroupTopicsRows } from '@/components/chat/GroupTopicsRows'
import { MenuItem, MenuSeparator } from '@/components/ui/Menu'
import { followLink } from '@/lib/guguLinks'
import { useChatStore } from '@/store/chatContext'
import { PhoneComposerControl } from '../composer/PhoneComposerControls'
import { openPhoneSidebarSession } from './phone-sidebar-navigation'
import { CreateTarget, type ExistingSessionModel } from '../../components/session-watch/CreateTarget'
import { engineLabel } from '@/lib/usage/engineLabel'
import type { PhoneSessionSidebarModel } from './usePhoneSessionSidebar'
import './room-composer-catalog'
import { phoneMenuBar } from '../composer/phone-menu-bar'
import { PhoneAgentRow } from './PhoneAgentRow'
import { pinnedAgentsFirst } from './phone-agent-pins'
import { useAuth } from '@/store/auth'
import { PhoneMenuList, PhoneMenuRows, PhoneMenuState, PhoneRoomMenu } from './PhoneRoomMenu'
import { phoneTopicRows, roomTopicsMark } from './room-composer-models'

export const PhoneSessionSidebarControls = observer(function PhoneSessionSidebarControls({ sidebar, model, nativeSkills, liveControl, settingsHost }: { settingsHost?: HTMLDivElement | null; liveControl?: ReactNode; sidebar: PhoneSessionSidebarModel; modelControl?: ReactNode; model?: ExistingSessionModel; nativeSkills?: ReactNode }) {
  const { t } = useTranslation('mobileRoomControls')
  const { anchor, listed, directory, devices, identitiesById, families, source, topics, sessionId } = sidebar
  const current = directory.find(row => row.session.conversationId === sessionId)
  const device = devices.find(one => one.device_id === current?.deviceId)
  const machine = device ? { device, localProjectId: current?.session.projectId ?? '', path: '', available: device.is_online } : undefined
  const harness = current?.session.harness ?? null
  const [view, setView] = useState<'agents' | 'topics' | null>(null)
  const show = (which: 'topics' | 'agents') => (open: boolean) => setView(shown => open ? which : shown === which ? null : shown)
  const { t: tm } = useTranslation('messaging')
  const { chats } = useChatStore('chats')
  const userId = useAuth().user?.id
  const topicRows = phoneTopicRows(topics.topics ?? [], chats)
  const menu = phoneMenuBar(source ? 'roomAgent' : 'agent', { topics: true, agents: listed.length > 0 })
  const nextEntry = !anchor ? null : anchor.kind === 'agent' ? `session:${families.topLevelOf.get(anchor.agentUserId)?.[0]?.id ?? sessionId}` : `chat:${anchor.chatId}`
  const agents = view === 'agents' ? pinnedAgentsFirst(listed, agent => agent.agentUserId, chats).map(agent => {
    const row = directory.find(row => row.session.conversationId === agent.id)
    const identity = identitiesById[agent.agentUserId ?? '']
    return { agent, identity, name: identity?.display_name ?? row?.session.title ?? '' }
  }) : []
  return <div className="gg-phone-room-controls" data-testid="phone-session-sidebar-controls" data-anchor-kind={anchor?.kind} data-anchor-chat={anchor?.chatId}>
    <CreateTarget settingsHost={settingsHost} machine={machine} machineLabel={one => one.label ?? one.hostname ?? ''} busy={false}
      existingSession={{ agentName: harness ? engineLabel(harness) : '', model, hideDevice: !source && settingsHost === undefined }}
      configuration={{ options: null, selection: { harness, model: null, effort: null, permissionMode: null }, onChange: () => {}, models: null, modelsState: 'ready' }}
      nativeSkills={nativeSkills} liveControl={liveControl}
      controlsExtra={<>
      {menu.includes('topics') && <PhoneRoomMenu open={view === 'topics'} onOpenChange={show('topics')} label={t('topics')}
        control={<PhoneComposerControl label={t('topics')} icon={<PhoneTopicsGlyph />} mark={roomTopicsMark(sidebar.topicSource, topicRows, chats)} menuExpanded={view === 'topics'} testId="phone-room-topics" />}>
        {topics.error ? <PhoneMenuState kind="failed" title={topics.error} onRetry={topics.reload} />
          : topics.topics === null && sidebar.topicSource ? <PhoneMenuState kind="loading" title={t('loadingTopics')} />
            : <GroupTopicsRows topics={view === 'topics' ? topicRows : []} list={PhoneMenuList}
              empty={<PhoneMenuState kind="empty" title={tm('history.empty.topics')} hint={tm('topic.menu.emptyHint')} />} onOpen={id => { followLink({ kind: 'chat', chatId: id }) }}
              lead={source && <>
                <MenuItem data-testid="phone-room-main" className="gg-phone-room-menu-back" icon={<ArrowLeft />} onClick={() => { followLink({ kind: 'chat', chatId: source }) }}>{tm('groupDetails.backToGroup')}</MenuItem>
                <MenuSeparator />
              </>} />}
      </PhoneRoomMenu>}
      {menu.includes('agents') && <PhoneRoomMenu open={view === 'agents'} onOpenChange={show('agents')} label={t('agents')} count={listed.length}
        control={<PhoneComposerControl label={t('agents')} icon={<PhoneAgentsGlyph />} menuExpanded={view === 'agents'} testId="phone-room-agents" />}>
        <PhoneMenuRows items={agents} nameOf={row => row.name}>
          {({ agent, identity, name }) => <PhoneAgentRow key={agent.id} agentUserId={agent.agentUserId} mine={!!userId && identity?.owner_user_id === userId}
            onArchive={archive => { setView(null); void archive().finally(() => setView('agents')) }} name={name} seed={agent.agentUserId ?? agent.id} avatar={identity?.avatar}
            row={{ 'data-testid': 'phone-sidebar-agent', 'data-session-id': agent.id }} onClick={() => { openPhoneSidebarSession(agent.id, nextEntry ?? undefined) }} />}
        </PhoneMenuRows>
      </PhoneRoomMenu>}
      </>} />
  </div>
})
