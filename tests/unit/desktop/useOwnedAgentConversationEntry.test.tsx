// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useOwnedAgentConversationEntry } from '../../../apps/desktop/src/hooks/useOwnedAgentConversationEntry'
import { OpeningSuperseded } from '../../../apps/desktop/src/lib/ownedAgentConversation'
import { APP_SHOW_SESSION_EVENT } from '../../../apps/desktop/src/session/shared/extensions/app-runtime-protocol'

const mocks = vi.hoisted(() => ({
  retiredId: null as string | null,
  raiseWindow: vi.fn(),
  show: vi.fn(),
  showBeside: vi.fn(),
  readStore: vi.fn(),
  findSession: vi.fn(),
  compose: vi.fn(),
  openTarget: vi.fn(),
  prepareGroup: vi.fn(),
  suspend: vi.fn(),
  resume: vi.fn(),
  host: vi.fn(),
  focus: vi.fn(),
  notice: vi.fn(),
  steps: [] as unknown[],
}))
vi.mock('@renderer/lib/stores/app-state-ref', () => ({
  appState: { history: { step: (go: () => void) => { const before = mocks.show.mock.calls.length + mocks.showBeside.mock.calls.length; go(); mocks.steps.push(mocks.show.mock.calls.length + mocks.showBeside.mock.calls.length - before) } } },
}))

vi.mock('@/lib/ownedAgentConversation', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../apps/desktop/src/lib/ownedAgentConversation')>()),
  ownedAgentConversation: mocks.findSession,
}))
vi.mock('@/lib/retiredAssistant', () => ({
  useRetiredAssistant: () => mocks.retiredId ? { state: 'value', value: { agentId: mocks.retiredId } } : { state: 'unknown' },
}))
vi.mock('@/store/chatContext', async () => ({
  appendToDraft: (await import('../../../apps/desktop/src/store/chatDraftWrites')).appendToDraft,
  useChatStoreReader: () => mocks.readStore,
}))
vi.mock('@/lib/composeDraft', () => ({ composeSessionDraft: mocks.compose }))
vi.mock('@renderer/app/screen-layout-actions', () => ({ raiseWindowOf: mocks.raiseWindow, showOnScreen: mocks.show, showBesideOnScreen: mocks.showBeside }))
vi.mock('@renderer/lib/machine-routing', () => ({ machineCodec: () => ({ inbound: (id: string) => `remote:${id}` }) }))
vi.mock('@/lib/guguLinks', () => ({ openTarget: mocks.openTarget }))
vi.mock('@/lib/sessionpageViewRequestBridge', () => ({ readSessionpageViewRequestBridge: () => ({ prepareGroupSession: mocks.prepareGroup }) }))
vi.mock('@/lib/ownedAgentResources', () => ({
  suspendOwnedAgentResources: mocks.suspend, resumeOwnedAgentResources: mocks.resume, hostOwnedAgentResources: mocks.host,
}))
vi.mock('@/lib/composerEntryFocus', () => ({ requestComposerEntryFocus: mocks.focus }))
vi.mock('@/lib/notices', () => ({ notify: mocks.notice }))
vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: () => undefined }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', () => ({
  directoryDevices: () => [], liveDeviceSessions: () => [], directoryRows: () => [],
}))

type Open = ReturnType<typeof useOwnedAgentConversationEntry>
type DraftFile = { id: string; file: File; kind: 'image' | 'file' }

const localSession = { kind: 'local', projectId: 'project', sessionId: 'session' }
const owner = 'owner'
const agent = { id: 'agent', type: 'agent' as const, owner_user_id: owner, display_name: 'Agent', avatar: null, bio: null }
const chatId = 'agent-chat'

let root: ReturnType<typeof createRoot>
let container: HTMLDivElement
let open: Open
let store: ReturnType<typeof fixtureStore>
let onOpen: () => void

function fixtureStore() {
  const drafts: Record<string, string> = {}
  const draftAttachments: Record<string, DraftFile[]> = {}
  return {
    drafts, draftAttachments, identitiesById: { [agent.id]: agent },
    writeDraft: vi.fn((id: string, text: string) => { drafts[id] = text }),
    setDraftAttachments: vi.fn((id: string, files: DraftFile[]) => { draftAttachments[id] = files }),
    setActiveChatId: vi.fn(),
  }
}

function Host({ ownerId, mobile }: { ownerId: string; mobile: boolean }) {
  open = useOwnedAgentConversationEntry({ ownerId, mobile, chats: () => [], onOpen })
  return null
}

async function render(ownerId = owner, mobile = false) {
  await act(async () => root.render(<Host ownerId={ownerId} mobile={mobile} />))
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.steps.length = 0
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.retiredId = null
  store = fixtureStore()
  mocks.readStore.mockReturnValue(store)
  mocks.findSession.mockResolvedValue(localSession)
  onOpen = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('declines an unrelated or retired agent before looking up a private task', async () => {
  await render('another-owner')
  expect(open(chatId, agent.id)).toBe(false)
  mocks.retiredId = agent.id
  await render()
  expect(open(chatId, agent.id)).toBe(false)
  expect(mocks.findSession).not.toHaveBeenCalled()
  expect(store.setActiveChatId).not.toHaveBeenCalled()
})

it('keeps edits made during a group draft send and removes only the sent attachments', async () => {
  const existing = new File(['old'], 'old.txt', { type: 'text/plain' })
  const incoming = new File(['new'], 'new.png', { type: 'image/png' })
  const edited = new File(['later'], 'later.txt', { type: 'text/plain' })
  const finished = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const groupRequest = Object.assign(vi.fn(), { requestId: 'request-1' })
  mocks.prepareGroup.mockReturnValue(groupRequest)
  mocks.compose.mockImplementation(() => { entered.resolve(); return finished.promise })
  store.drafts[chatId] = 'existing draft'
  store.draftAttachments[chatId] = [{ id: 'prior', file: existing, kind: 'file' }]
  await render()
  const receipt = { resolve: vi.fn(), reject: vi.fn() }
  expect(open(chatId, agent.id, { text: 'added text', append: true, files: [incoming] }, 'source-group', undefined, receipt)).toBe(true)
  await entered.promise
  expect(mocks.prepareGroup).toHaveBeenCalledWith('source-group', localSession)
  expect(mocks.compose).toHaveBeenCalledWith(
    { session: { projectId: 'project', conversationId: 'session' } },
    'existing draft\nadded text', false, [existing, incoming], 'request-1',
  )
  expect(store.draftAttachments[chatId]).toMatchObject([{ kind: 'file' }, { kind: 'image' }])
  store.drafts[chatId] = 'edited after sending'
  store.setDraftAttachments(chatId, [...store.draftAttachments[chatId], { id: 'later', file: edited, kind: 'file' }])
  await act(async () => finished.resolve())
  expect(store.drafts[chatId]).toBe('edited after sending')
  expect(store.draftAttachments[chatId]).toEqual([{ id: 'later', file: edited, kind: 'file' }])
  expect(store.setActiveChatId).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
  expect(mocks.focus).toHaveBeenCalledWith('session:session')
  expect(receipt.resolve).toHaveBeenCalledOnce()
  expect(receipt.reject).not.toHaveBeenCalled()
})

it('rejects a pending resource opening if the owner switches before the task is found', async () => {
  const target = Promise.withResolvers<typeof localSession>()
  mocks.findSession.mockReturnValue(target.promise)
  await render()
  const receipt = { resolve: vi.fn(), reject: vi.fn() }
  expect(open(chatId, agent.id, undefined, undefined, 'resource', receipt)).toBe(true)
  expect(mocks.suspend).toHaveBeenCalledWith(owner, chatId)
  await render('another-owner')
  await act(async () => target.resolve(localSession))
  expect(receipt.reject).toHaveBeenCalledExactlyOnceWith(expect.any(OpeningSuperseded))
  expect(receipt.resolve).not.toHaveBeenCalled()
  expect(mocks.openTarget).not.toHaveBeenCalled()
  expect(mocks.host).not.toHaveBeenCalled()
  expect(mocks.resume).not.toHaveBeenCalled()
})

it('pushes a remote task on mobile without changing the underlying chat', async () => {
  const session = { projectId: 'remote-project', conversationId: 'remote-session' }
  mocks.findSession.mockResolvedValue({ kind: 'remote', deviceId: 'fixture-device', session })
  const shown = vi.fn()
  window.addEventListener(APP_SHOW_SESSION_EVENT, shown)
  try {
    await render(owner, true)
    const receipt = { resolve: vi.fn(), reject: vi.fn() }
    await act(async () => { expect(open(chatId, agent.id, undefined, undefined, undefined, receipt)).toBe(true) })
    expect(shown).toHaveBeenCalledWith(expect.objectContaining({ detail: { deviceId: 'fixture-device', session } }))
    expect(store.setActiveChatId).not.toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
    expect(mocks.openTarget).not.toHaveBeenCalled()
    expect(mocks.focus).not.toHaveBeenCalled()
    expect(receipt.resolve).toHaveBeenCalledOnce()
  } finally {
    window.removeEventListener(APP_SHOW_SESSION_EVENT, shown)
  }
})

it('says the phone shows the agent while its draft is still on the way', async () => {
  mocks.findSession.mockResolvedValue({ kind: 'remote', deviceId: 'fixture-device', session: { projectId: 'remote-project', conversationId: 'remote-session' } })
  const handed = Promise.withResolvers<void>()
  mocks.compose.mockReturnValue(handed.promise)
  store.drafts[chatId] = 'left here'
  await render(owner, true)
  const receipt = { shown: vi.fn(), resolve: vi.fn() }
  await act(async () => { expect(open(chatId, agent.id, undefined, undefined, undefined, receipt)).toBe(true) })
  expect(mocks.compose, 'positive control: there is a draft to hand over').toHaveBeenCalledOnce()
  expect(receipt.shown).toHaveBeenCalledOnce()
  expect(receipt.resolve).not.toHaveBeenCalled()
  // A failure after that is told to the person: nobody else is asked to.
  await act(async () => handed.reject(new Error('no composer')))
  expect(receipt.resolve).not.toHaveBeenCalled()
  expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ tier: 'error' }))
})

describe('an agent with no conversation to open', () => {
  const gone = Object.assign(new Error('none'), { code: 'agent_conversation_missing' })
  beforeEach(() => { mocks.findSession.mockRejectedValue(gone) })

  it.each([[undefined, 'show'], ['beside', 'showBeside']] as const)('puts its own block on screen (%s), which says so, and no notice', async (place, shown) => {
    await render()
    await act(async () => { expect(open(chatId, agent.id, undefined, undefined, undefined, undefined, undefined, place)).toBe(true) })
    await vi.waitFor(() => expect(mocks[shown]).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', chatId }))
    expect(onOpen).toHaveBeenCalledOnce()
    expect(mocks.notice).not.toHaveBeenCalled()
    expect(mocks.steps, 'it went on screen as one step of the back stack').toEqual([1])
  })

  it('is told by a notice on a phone, which has no blocks', async () => {
    await render(owner, true)
    await act(async () => { expect(open(chatId, agent.id)).toBe(true) })
    await vi.waitFor(() => expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ tier: 'error' })))
    expect(mocks.show).not.toHaveBeenCalled()
  })

  it('is handed to an asker that says so itself', async () => {
    await render()
    const receipt = { missing: vi.fn(), reject: vi.fn() }
    await act(async () => { expect(open(chatId, agent.id, undefined, undefined, undefined, receipt)).toBe(true) })
    await vi.waitFor(() => expect(receipt.missing).toHaveBeenCalledExactlyOnceWith(gone))
    expect(receipt.reject).not.toHaveBeenCalled()
    expect(mocks.show).not.toHaveBeenCalled()
    expect(mocks.notice).not.toHaveBeenCalled()
  })
})

// Clicking the same sidebar entry again must raise its existing native window even when main navigation is unchanged.
it('raises the existing Agent window without changing the main selection', async () => {
  mocks.raiseWindow.mockReturnValue(true)
  await render()
  await act(async () => { expect(open(chatId, agent.id)).toBe(true) })
  await vi.waitFor(() => expect(mocks.raiseWindow).toHaveBeenCalledWith({ kind: 'session', projectId: 'project', sessionId: 'session' }))
  expect(mocks.openTarget).not.toHaveBeenCalled()
  expect(store.setActiveChatId).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
})
