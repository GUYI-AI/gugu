// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { followRendererSession } from '@/lib/replica'
import { useTopicOrigin } from '@/components/chat/useTopicOrigin'
import { announceMessageGone } from '@/lib/messageGone'
import { announceRosterChanges } from '@/lib/rosterChanges'
import { message } from '../../support/testHarness'

const { read, visible, identities } = vi.hoisted(() => ({
  read: vi.fn<(id: string, viewer: string, signal: AbortSignal) => Promise<MessageItem | null>>(),
  visible: vi.fn(async (_viewer: string, rows: MessageItem[]) => rows),
  identities: vi.fn(async () => [{ display_name: 'Source Author' }]),
}))
vi.mock('@/lib/chat', () => ({ readAuthorizedMessageById: read }))
vi.mock('@/lib/messageIngest', () => ({ visibleMessageRows: visible }))
vi.mock('@/lib/identityReadAdapter', () => ({ readDisplayIdentities: identities }))
vi.mock('@/lib/connection/link', async original => {
  const existing = await original<typeof import('@/lib/connection/link')>()
  return { ...existing, link: { ...existing.link, state: () => 'up' } }
})

let root: Root
let host: HTMLDivElement
const origin = message({ id: 'source-message', chat_id: 'source-chat', sender_user_id: 'author', content: 'Read-only source' })

function Probe({ viewer }: { viewer: string | null }) {
  const source = useTopicOrigin('topic', 'source-chat', 'source-message', viewer)
  return source ? <span>{source.author}: {source.message.content}</span> : null
}

beforeEach(() => {
  followRendererSession('SIGNED_IN', 'viewer')
  vi.clearAllMocks()
  read.mockResolvedValue(origin)
  visible.mockImplementation(async (_viewer, rows) => rows)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  followRendererSession('SIGNED_OUT', null)
})

it('shows the authorized original, then clears it before a seat change can resolve', async () => {
  await act(async () => root.render(<Probe viewer="viewer" />))
  await act(async () => { await vi.waitFor(() => expect(identities).toHaveBeenCalled()) })
  await vi.waitFor(() => expect(host.textContent).toBe('Source Author: Read-only source'))
  expect(read).toHaveBeenCalledWith('source-message', 'viewer', expect.any(AbortSignal))
  let finish!: (value: MessageItem | null) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await act(async () => announceRosterChanges('viewer', [{ chatId: 'source-chat', memberId: 'viewer', left: true }]))
  expect(host.textContent).toBe('')
  await act(async () => finish(null))
  expect(host.textContent).toBe('')
})

it('discards late results after account switch and respects local hide before display', async () => {
  let finish!: (value: MessageItem | null) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  followRendererSession('SIGNED_IN', 'old')
  await act(async () => root.render(<Probe viewer="old" />))
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  const firstSignal = read.mock.calls[0]![2]
  read.mockResolvedValueOnce(null)
  await act(async () => { followRendererSession('SIGNED_IN', 'other'); root.render(<Probe viewer="other" />) })
  expect(firstSignal.aborted).toBe(true)
  await act(async () => finish(origin))
  expect(host.textContent).toBe('')
  visible.mockResolvedValueOnce([])
  await act(async () => announceMessageGone('source-chat', undefined, { accountId: 'other', messageId: 'source-message' }))
  expect(host.textContent).toBe('')
})

it.each([
  { chat_id: 'another-chat' },
  { retracted_at: '2026-12-14T00:00:00Z' },
  { is_whisper: true },
])('does not draw an ineligible source: %j', async patch => {
  read.mockResolvedValueOnce({ ...origin, ...patch })
  await act(async () => root.render(<Probe viewer="viewer" />))
  expect(host.textContent).toBe('')
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  expect(identities).not.toHaveBeenCalled()
})
