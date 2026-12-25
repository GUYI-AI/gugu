// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { ChatView } from '@gugu/session-chat-ui'
import type { writeRead } from '@/lib/readWriter'
import type { publishNativeConversationVisibility } from '@/lib/nativeConversationVisibility'
import { useNativeConversationRead } from '@/hooks/useNativeConversationRead'

type Summary = Pick<SessionpageSessionSummary, 'nativeOwnerNotificationUnreadCount' | 'agent' | 'nativeInputVersion' | 'nativeUnreadKeys' | 'nativeUnreadAliases'>

const io = vi.hoisted(() => {
  const snapshot: { summary: Summary | undefined } = { summary: undefined }
  return {
    snapshot,
    write: vi.fn<typeof writeRead>(),
    visibility: vi.fn<typeof publishNativeConversationVisibility>(),
    ownerRead: vi.fn(),
    warn: vi.fn(),
  }
})

vi.mock('@/hooks/useConversationSessionSummary', () => ({
  useConversationSessionSummary: (_id: string | undefined, _device: string | null, pick: (summary: Summary | undefined) => unknown) =>
    pick(io.snapshot.summary),
}))
vi.mock('@/hooks/useOwnerNotificationRead', () => ({ useOwnerNotificationRead: io.ownerRead }))
vi.mock('@/lib/chatSummariesBridge', () => ({ useChatSummariesSelect: () => undefined }))
vi.mock('@/lib/nativeConversationVisibility', () => ({ publishNativeConversationVisibility: io.visibility }))
vi.mock('@/lib/readWriter', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/readWriter')>(),
  writeRead: io.write,
}))
vi.mock('@/lib/log', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/log')>()
  return {
    ...actual,
    rendererLogger: (subsystem: string) => subsystem === 'session/read' ? { warn: io.warn } : actual.rendererLogger(subsystem),
  }
})

const itemId = 'turn:message:msg_alpha'
const turns: readonly TranscriptTurn[] = [{
  id: 'turn', seq: 1, initiator: 'agent',
  items: [{ kind: 'message', id: itemId, seq: 1, role: 'assistant', text: 'First reply' }],
}]
const readTurns = () => turns
const summary = {
  nativeInputVersion: 2,
  nativeOwnerNotificationUnreadCount: 0,
  nativeUnreadKeys: ['journal-alpha'],
  nativeUnreadAliases: { msg_alpha: 'journal-alpha' },
} satisfies Summary

let root: Root | undefined
let latest: ReturnType<typeof useNativeConversationRead> | undefined

function Harness({ sessionId, shown }: { sessionId: string; shown: boolean }) {
  latest = useNativeConversationRead('host', sessionId, shown, readTurns)
  return null
}

function callbacks() {
  if (!latest) throw new Error('native conversation read hook did not render')
  return latest
}

async function render(shown: boolean, sessionId = 'chat') {
  root ??= createRoot(document.createElement('div'))
  await act(async () => { root?.render(<Harness sessionId={sessionId} shown={shown} />) })
}

async function tick(ms = 500) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

function chatView(openItem: ChatView['openItem']): ChatView {
  const noop = () => {}
  const emptyFind = async () => ({ total: 0, currentIndex: -1 })
  return {
    composerSlot: null,
    heroSlot: null,
    contentOverlay: null,
    setShown: noop,
    setCommands: noop,
    scrollToTop: noop,
    scrollToBottom: noop,
    scrollToItem: noop,
    revealItem: () => false,
    openItem,
    loadOlder: noop,
    toggleCollapsed: noop,
    setContentPadding: noop,
    setScrollMode: noop,
    setComposerPlacement: noop,
    find: emptyFind,
    findStep: emptyFind,
    clearFind: noop,
    setModel: noop,
    dispose: noop,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.useFakeTimers()
  io.snapshot.summary = summary
  io.write.mockResolvedValue()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  latest = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('useNativeConversationRead', () => {
  it('retries opening the aliased unread reply and opens it once per visible entry', async () => {
    const open = vi.fn<ChatView['openItem']>().mockReturnValueOnce(false).mockReturnValue(true)
    await render(true)
    callbacks().onReady(chatView(open))
    await tick()
    expect(open.mock.calls).toEqual([
      [itemId, { preserveActivity: true }], [itemId, { preserveActivity: true }],
    ])
    await tick(1000)
    expect(open).toHaveBeenCalledTimes(2)

    await render(false)
    await tick(1000)
    expect(open).toHaveBeenCalledTimes(2)
    await render(true)
    expect(open).toHaveBeenCalledTimes(3)
    expect(io.ownerRead).toHaveBeenLastCalledWith('host', 'chat', true, true)
  })

  it('keeps a visible unread reply queued through an in-flight failure', async () => {
    const response = Promise.withResolvers<void>()
    io.write.mockReturnValueOnce(response.promise)
    await render(true)
    callbacks().onAtBottomChange(true)
    callbacks().onVisibleItems([itemId, 'already-read'])
    expect(io.visibility).toHaveBeenLastCalledWith(expect.any(String), {
      sessionId: 'chat', visible: [itemId, 'already-read'], dmIds: new Map(), atTail: true,
    })
    await tick()
    expect(io.write).toHaveBeenCalledExactlyOnceWith({
      kind: 'native', deviceId: 'host', conversationId: 'chat', itemIds: [itemId],
    })
    await tick(1500)
    expect(io.write).toHaveBeenCalledTimes(1)

    await act(async () => { response.reject(new Error('offline')) })
    await tick()
    expect(io.write).toHaveBeenCalledTimes(2)
    expect(io.warn).toHaveBeenCalledTimes(1)
    await tick()
    expect(io.write).toHaveBeenCalledTimes(2)
  })

  it('holds acknowledgement in a hidden document and drops the old view state when the session changes', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await render(true)
    callbacks().onVisibleItems([itemId])
    await tick(1000)
    expect(io.write).not.toHaveBeenCalled()

    await render(true, 'next-chat')
    visibility.mockReturnValue('visible')
    await tick(1000)
    expect(io.visibility).toHaveBeenLastCalledWith(expect.any(String), null)
    expect(io.write).not.toHaveBeenCalled()

    callbacks().onVisibleItems([itemId])
    await tick()
    expect(io.write).toHaveBeenCalledExactlyOnceWith({
      kind: 'native', deviceId: 'host', conversationId: 'next-chat', itemIds: [itemId],
    })
  })
})
