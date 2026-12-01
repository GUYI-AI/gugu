// @vitest-environment jsdom
// #7199
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import type { Device } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { clickElement, createReactHarness, renderWithAppProviders, device } from '../../../support/testHarness'
import '../../../../apps/desktop/src/i18n/registerAssistantCatalog'

const mocks = vi.hoisted(() => ({ devices: [] as Device[], phones: [] as Device[], rows: [] as { deviceId: string; summary: SessionpageSessionSummary; live: boolean }[], localWorker: false, listed: true, identities: vi.fn(),wake:vi.fn() }))
const entry = vi.hoisted(() => ({ follow: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/guguLinks', async (original) => ({ ...await original<object>(), followLink: entry.follow }))
vi.mock('../../../../apps/desktop/src/hooks/useWakeCloudComputer',()=>({useCloudComputerWake:(target:unknown)=>{mocks.wake(target);return {issue:null,dropped:false,retry:vi.fn()}}}))
vi.mock('../../../../apps/desktop/src/components/assistant/TaskExchangeBubble',()=>({TaskExchangeBubble:({message}:{message:{content:string}})=><div>{message.content}</div>}))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', async original => ({ ...await original<object>(), readRequiredDisplayIdentities: mocks.identities }))
// The window shows the task's session through the phone task page (PeekSessionTimeline); its own reads are covered there.
vi.mock('../../../../apps/desktop/src/components/session-watch/PeekSessionTimeline', () => ({ PeekSessionTimeline: ({ sessionId, local, onBack, fallback }: { sessionId: string; local?: boolean; onBack: () => void; fallback?: React.ReactNode }) =>
  mocks.listed ? <div data-testid="task-chat-panel" data-session-id={sessionId} data-local={String(!!local)}><button type="button" data-testid="assistant-task-chat-close" onClick={onBack} /></div> : <>{fallback}</> }))
vi.mock('../../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: mocks.devices.map((device) => device.device_id === 'worker' ? { ...device, is_current_device: device.is_current_device || mocks.localWorker } : device), phones: mocks.phones }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { allListedSessions: () => mocks.rows, device: () => ({ label: 'Worker' }) } }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/assistant/assistant-home-sessions', () => ({
  homeTarget: () => 'home', homeSessions: () => ({ sessions: mocks.rows.map((row) => row.summary), live: true }), localHomeSessions: { loaded: false, sessions: [], error: null },
}))

import { AssistantTaskChatOpener } from '../../../../apps/desktop/src/components/assistant/AssistantTaskChatOpener'
import { OPEN_ASSISTANT_TASK_CHAT,openAssistantTaskChat, readAssistantTaskChat, showAssistantTaskChat } from '../../../../apps/desktop/src/lib/assistantTaskChat'
import { installAssistantShellBridge, publishAssistantShell } from '../../../../apps/desktop/src/lib/assistantShellBridge'
import { installShellSlots, readShellSlots } from '../../../../apps/desktop/src/lib/shellSlots'
// The identity directory (the IM library's identities, pushed through its bridge): what a task window reads for an agent
// not in contacts — the real `useAvatarIdentity` reads it, and asks it (`ensure`) for an id it lacks.
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '../../../../apps/desktop/src/lib/identityDirectoryBridge'
const directory = { ensured: [] as string[] }
const ensure = (ids: readonly string[]) => { directory.ensured.push(...ids) }
import { publishDirectoryDevices, retainDeviceSessions, updateDeviceSessions } from '../../../../apps/desktop/src/session/shared/remote-sessions/session-directory'

let harness: ReturnType<typeof createReactHarness>
const summary = (conversationId: string, userId: string, parentConversationId: string | null = null): SessionpageSessionSummary => ({
  conversationId, projectId: 'p', title: conversationId, harness: 'codex', runtime: 'acp', agentStatus: 'idle', lastInteractedAt: '2026-10-16T12:00:00Z', supported: false, agent: { userId }, parentConversationId,
})
const assistant = { id: 'assistant', display_name: '咕咕', avatar: null, created_at: null }
beforeEach(() => {
  harness = createReactHarness()
  installAssistantShellBridge()
  installShellSlots()
  showAssistantTaskChat(null)
  mocks.localWorker = false
  mocks.listed = true
  mocks.identities.mockReset()
  installIdentityDirectoryBridge()
  directory.ensured = []
  publishIdentityDirectory({}, ensure)
  mocks.wake.mockReset()
  mocks.rows = [{ deviceId: 'home', summary: summary('assistant-session', 'assistant'), live: true }, { deviceId: 'worker', summary: summary('task-session', 'task-agent', 'assistant-session'), live: false }]
  mocks.devices = [device('worker', [], { label: 'Worker', is_online: false, session_digest: [{ conversationId: 'task-session', projectId: 'p', projectName: 'Project', title: 'task-session', agentUserId: 'task-agent', parentConversationId: 'assistant-session', agentStatus: 'idle', lastInteractedAt: '2026-10-16T12:00:00Z', harness: 'codex', supported: false }] }), device('home', [], { label: 'Home' })]
  mocks.phones = []
  entry.follow.mockReset()
  // The window shows this account's assistant.
  publishAssistantShell({ cloudAvailable: false, canHostHere: true, cloud: null, loadError: null, assistant, assistantState: 'found', ownerName: 'U', ownerId: 'user-1', chatId: 'assistant-dm', home: null, setup: null, member: false, preparing: false })
  retainDeviceSessions([])
  publishDirectoryDevices(mocks.devices)
  for (const row of mocks.rows) updateDeviceSessions(row.deviceId, { sessions: [row.summary], cached: false, connected: true, loading: false, error: null })
})
afterEach(() => { harness.cleanup(); showAssistantTaskChat(null); retainDeviceSessions([]); publishDirectoryDevices([]) })

// The assistant is retired: on a computer a task it started is an ordinary session, opened as any session is.
it('on a computer opens the task as an ordinary session, nothing said', async () => {
  const task = { workId: 'w1', title: 'T', assistantId: 'assistant', taskAgentId: 'task-agent', task: { sessionId: 'task-session', deviceId: 'worker' }, assistants: [] }
  const toast = vi.fn()
  await renderWithAppProviders(harness, <AssistantTaskChatOpener visible desktop />, { toast })
  await act(async () => { window.dispatchEvent(new CustomEvent(OPEN_ASSISTANT_TASK_CHAT, { detail: task })) })
  expect(entry.follow).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'task-session', deviceId: 'worker' })
  expect(toast).not.toHaveBeenCalled()
})

describe('assistant task rows open the task chat on both shells', () => {
  // Cloud task list and offline history contracts are covered by
  // AssistantAccountTaskLists / AssistantWorkHistory. Device-directory and
  // manual transcript retry cases no longer describe this pane's data source.
  it('opens the task chat inside its pane without a modal or shell navigation, and returns to the same draft', async () => {
    const open = vi.fn()
    const contacts = [assistant, { id: 'task-agent', display_name: '报告任务', avatar: null }].map((contact) => ({ ...contact, bio: null, type: 'agent' as const, owner_user_id: 'user-1' }))
    await renderWithAppProviders(harness, <><input data-testid="assistant-draft" defaultValue="未发完的交代" /><section data-testid="task-pane" ref={(node) => readShellSlots()?.setSlot('assistant:task-chat', node)} /><AssistantTaskChatOpener visible /></>, { contacts: { contacts } })
    act(() => openAssistantTaskChat('assistant', mocks.rows[1]!, mocks.rows))
    expect(open).not.toHaveBeenCalled()
    const popup = document.querySelector<HTMLElement>('[data-testid="assistant-task-chat-window"]')!
    expect(harness.container.querySelector('[data-testid="task-pane"]')?.contains(popup)).toBe(true)
    expect(document.querySelector('[role="dialog"], [aria-modal="true"], [data-slot="sheet-backdrop"]')).toBeNull()
    expect(popup?.querySelector('[data-testid="task-chat-panel"]')?.getAttribute('data-session-id')).toBe('task-session')
    expect(popup?.querySelector('[data-testid="task-chat-panel"]')?.getAttribute('data-local')).toBe('false')
    expect(readAssistantTaskChat('user-1', 'task-agent')?.task.sessionId).toBe('task-session')
    expect(readAssistantTaskChat('different-owner', 'task-agent')).toBeNull()
    await clickElement(popup.querySelector<HTMLElement>('[data-testid="assistant-task-chat-close"]')!)
    expect(document.querySelector('[data-testid="assistant-task-chat-window"]')).toBeNull()
    expect(harness.container.querySelector<HTMLInputElement>('[data-testid="assistant-draft"]')?.value).toBe('未发完的交代')
  })
  it('reads a task on this computer over IPC, the way the assistant progress footnote does', async () => {
    mocks.localWorker = true
    const contacts = [assistant, { id: 'task-agent', display_name: '本机任务', avatar: null }].map((contact) => ({ ...contact, bio: null, type: 'agent' as const, owner_user_id: 'user-1' }))
    await renderWithAppProviders(harness, <><section ref={(node) => readShellSlots()?.setSlot('assistant:task-chat', node)} /><AssistantTaskChatOpener visible /></>, { contacts: { contacts } })
    act(() => openAssistantTaskChat('assistant', mocks.rows[1]!, mocks.rows))
    expect(document.querySelector('[data-testid="task-chat-panel"]')?.getAttribute('data-local')).toBe('true')
  })
  it('keeps its own header and a loading state until the task session is listed', async () => {
    mocks.listed = false
    const contacts = [assistant, { id: 'task-agent', display_name: '报告任务', avatar: null }].map((contact) => ({ ...contact, bio: null, type: 'agent' as const, owner_user_id: 'user-1' }))
    await renderWithAppProviders(harness, <><section ref={(node) => readShellSlots()?.setSlot('assistant:task-chat', node)} /><AssistantTaskChatOpener visible /></>, { contacts: { contacts } })
    act(() => openAssistantTaskChat('assistant', mocks.rows[1]!, mocks.rows))
    const pane = document.querySelector<HTMLElement>('[data-testid="assistant-task-chat-window"]')!
    expect(pane.textContent).toContain('报告任务')
    await clickElement(pane.querySelector<HTMLElement>('[data-testid="assistant-task-chat-close"]')!)
    expect(document.querySelector('[data-testid="assistant-task-chat-window"]')).toBeNull()
  })
  it('refuses an agent owned by another person', async () => {
    const open = vi.fn(), toast = vi.fn()
    const contacts = [assistant, { id: 'task-agent', display_name: 'Someone else', avatar: null }].map((contact) => ({ ...contact, bio: null, type: 'agent' as const, owner_user_id: contact.id === 'assistant' ? 'user-1' : 'different-owner' }))
    await renderWithAppProviders(harness, <AssistantTaskChatOpener visible />, { contacts: { contacts }, toast })
    act(() => openAssistantTaskChat('assistant', mocks.rows[1]!, mocks.rows))
    expect(open).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.any(String), 'error', 'Task identity is not owned by the signed-in account')
  })
  it('opens a newly spawned agent before its contacts snapshot arrives, after checking its canonical owner', async () => {
    let finish!: (contacts: unknown[]) => void
    mocks.identities.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const contacts = [{ ...assistant, bio: null, type: 'agent' as const, owner_user_id: 'user-1' }]
    const toast = vi.fn()
    await renderWithAppProviders(harness, <><section ref={node => readShellSlots()?.setSlot('assistant:task-chat', node)} /><AssistantTaskChatOpener visible /></>, { contacts: { contacts }, toast })
    act(() => { openAssistantTaskChat('assistant', mocks.rows[1]!, mocks.rows); openAssistantTaskChat('assistant', mocks.rows[1]!, mocks.rows) })
    expect(mocks.identities).toHaveBeenCalledOnce()
    expect(mocks.identities).toHaveBeenCalledWith(['task-agent'])
    await act(async () => { finish([{ id: 'task-agent', display_name: '新调研', avatar: null, bio: null, type: 'agent', owner_user_id: 'user-1' }]) })
    expect(document.querySelector('[data-testid="task-chat-panel"]')?.getAttribute('data-session-id')).toBe('task-session')
    expect(toast).not.toHaveBeenCalled()
  })
  it('does not use a freshly read identity owned by someone else', async () => {
    mocks.identities.mockResolvedValue([{ id: 'task-agent', display_name: 'Foreign task', type: 'agent', owner_user_id: 'someone-else' }])
    const toast = vi.fn()
    const contacts = [{ ...assistant, bio: null, type: 'agent' as const, owner_user_id: 'user-1' }]
    await renderWithAppProviders(harness, <AssistantTaskChatOpener visible />, { contacts: { contacts }, toast })
    act(() => openAssistantTaskChat('assistant', mocks.rows[1]!, mocks.rows))
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.any(String), 'error', 'Task identity is not owned by the signed-in account'))
    expect(document.querySelector('[data-testid="assistant-task-chat-window"]')).toBeNull()
  })
})
