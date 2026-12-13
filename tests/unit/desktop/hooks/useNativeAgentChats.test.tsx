// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { useNativeAgentChats } from '../../../../apps/desktop/src/hooks/useNativeAgentChats'
import { chatLinesWithExplicitCalls } from '../../../../apps/desktop/src/lib/chatLineUnread'
import { installOwnedAgentEntry } from '../../../../apps/desktop/src/lib/ownedAgentConversation'
import {
  publishDirectoryDevices,
  removeDeviceSessions,
  updateDeviceSessions,
} from '../../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory'
import { chat, createReactHarness, device } from '../../../support/testHarness'

const host = 'native-chat-fixture'
const early = '2026-10-01T09:00:00.000Z'
const latest = '2026-10-01T10:00:00.000Z'
const later = '2026-10-01T11:00:00.000Z'

function session(id: string, overrides: Partial<SessionpageSessionSummary> = {}): SessionpageSessionSummary {
  return {
    conversationId: id,
    projectId: 'project',
    title: id,
    harness: 'codex',
    runtime: 'acp',
    agentStatus: null,
    lastInteractedAt: early,
    supported: true,
    agent: { userId: 'owned-agent' },
    ...overrides,
  }
}

function publishSessions(sessions: SessionpageSessionSummary[]) {
  updateDeviceSessions(host, { cached: false, loading: false, sessions })
}

let harness: ReturnType<typeof createReactHarness>
let uninstallEntry: () => void
let projected: ChatItem[]

function Probe({ chats }: { chats: ChatItem[] }) {
  projected = useNativeAgentChats(chats)
  return null
}

beforeEach(() => {
  harness = createReactHarness()
  uninstallEntry = installOwnedAgentEntry({ owns: id => id === 'owned-agent', open: () => false })
  publishDirectoryDevices([device(host, [])])
})

afterEach(() => {
  harness.cleanup()
  removeDeviceSessions(host)
  publishDirectoryDevices([])
  uninstallEntry()
})

it('takes the newest preview across owned tasks and counts notifications from the most recent task', async () => {
  const otherSession = session('other-task', {
    nativeLastMessage: { text: 'latest reply', at: latest, activityVersion: 1, activity: null },
    nativeOwnerNotificationUnreadCount: 8,
  })
  const recentSession = session('recent-task', {
    lastInteractedAt: latest,
    nativeLastMessage: { text: 'older reply', at: early, activityVersion: 1, activity: null },
    nativeOwnerNotificationUnreadCount: 3,
  })
  publishSessions([otherSession, recentSession])
  const ownedChat = chat({
    peer_user_id: 'owned-agent', calls: 2, last_message_at: latest,
    last_message_preview: 'cloud reply', last_message_notice: { kind: 'member-managed' },
  })
  await harness.render(<Probe chats={[ownedChat]} />)
  expect(projected[0]).toMatchObject({
    calls: 5, last_message_at: latest, last_message_preview: 'latest reply', last_message_notice: null,
  })
  const previous = projected
  await act(async () => publishSessions([recentSession, otherSession, session('unbound', { agent: null })]))
  expect(projected).toBe(previous)
})

it('includes native owner notifications in mentions until cleared, while ordinary DM calls stay unread only', async () => {
  const ownedChat = chat({ id: 'owned', peer_user_id: 'owned-agent', calls: 2, first_call: null })
  const dm = chat({ id: 'dm', peer_user_id: 'human', calls: 1, first_call: null })
  const task = session('task')
  publishSessions([{ ...task, nativeOwnerNotificationUnreadCount: 1 }])
  await harness.render(<Probe chats={[ownedChat, dm]} />)
  expect(projected[0]).toMatchObject({ calls: 3, first_call: null })
  expect([...chatLinesWithExplicitCalls(projected)]).toEqual(['owned'])
  await act(async () => publishSessions([task]))
  expect(projected[0]?.calls).toBe(2)
  expect(chatLinesWithExplicitCalls(projected).size).toBe(0)
})

it('keeps the cloud preview when native text is older or lacks activity classification', async () => {
  publishSessions([
    session('earlier', { nativeLastMessage: { text: 'older reply', at: early, activityVersion: 1, activity: null } }),
    session('legacy', { nativeLastMessage: { text: 'unclassified text', at: later } }),
  ])
  const ownedChat = chat({
    kind: 'dm', peer_user_id: 'owned-agent', last_message_at: latest,
    last_message_preview: 'current cloud reply', calls: 1,
  })
  await harness.render(<Probe chats={[ownedChat]} />)
  expect(projected[0]).toBe(ownedChat)
})

it('ignores native previews for groups and for agents the reader does not own', async () => {
  publishSessions([
    session('owned', { nativeLastMessage: { text: 'private owner preview', at: latest, activityVersion: 1, activity: null } }),
    session('unowned', {
      agent: { userId: 'unowned-agent' },
      nativeLastMessage: { text: 'another owner preview', at: latest, activityVersion: 1, activity: null },
    }),
  ])
  const group = chat({ id: 'group', kind: 'group', peer_user_id: 'owned-agent' })
  const unowned = chat({ id: 'unowned', peer_user_id: 'unowned-agent' })
  await harness.render(<Probe chats={[group, unowned]} />)
  expect(projected[0]).toBe(group)
  expect(projected[1]).toBe(unowned)
})
