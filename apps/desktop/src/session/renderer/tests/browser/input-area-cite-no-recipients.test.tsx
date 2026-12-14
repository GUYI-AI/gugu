import { useEffect } from 'react'
import type { Session } from '@supabase/supabase-js'
import { publishRendererSession } from '@/lib/sessionPublication'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { ComposerLinkNames } from '@/components/chat/ComposerLinkNames'
import { chatFileMetadata } from '@/lib/fileMetadataReplica'
import { useChatStore } from '@/store/chatContext'
import { writeChatDraft } from '@/store/chatDraftStorage'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'

// A cited file or a comment addresses no one: the only RPC the composer calls here is the audience preview.
const rpcs = vi.hoisted(() => [] as string[])
vi.mock('@/lib/supabase', async (original) => {
  const actual = await original<typeof import('@/lib/supabase')>()
  const rpc = (fn: string) => {
    rpcs.push(fn)
    if (fn === 'preview_message_notifications') return Promise.resolve({ data: {
      directed: false, everyone: false, everyoneAccepted: false, recipientIds: ['cite-agent'],
      activeIds: ['cite-agent'], agentIds: ['cite-agent'], rawActiveCount: 1, blockedCount: 0,
    }, error: null })
    return Promise.reject(new Error(`unexpected rpc ${fn}`))
  }
  return { ...actual, chatDb: new Proxy(actual.chatDb, { get: (target, key, receiver) => key === 'rpc' ? rpc : Reflect.get(target, key, receiver) }) }
})

const FILE = 'gugu-file://0b6f6c1e-58a4-4a39-9a37-3f1f4c7a2d10#L3'
const members = [{ id: 'cite-agent', name: 'Cite agent', type: 'agent' as const }, { id: 'cite-peer', name: 'Cite peer', type: 'human' as const }]
let root: Root
let host: HTMLDivElement
const onSend = vi.fn(async (_content: string, _options?: { toUserIds?: string[] | null }) => {})

function Seed({ text }: { text: string }) {
  const { writeDraft } = useChatStore('writeDraft')
  useEffect(() => queueMicrotask(() => writeDraft('cite-room', text)), [writeDraft, text])
  return null
}

async function mountWithCite() {
  root.render(<LocalizationProvider><ChatMessageComposer chatId="cite-room" currentUserId="cite-me" isGroupChat onSend={onSend} groupMembers={members} />
    <Seed text={`look @[notes.md](${FILE}) `} /></LocalizationProvider>)
  const input = page.getByTestId('chat-composer')
  await until('the cited line is a pill in the editor', () => input.elements().length === 1 && input.element().querySelector(`[data-mention-id="${FILE}"]`) !== null)
  return input
}

beforeEach(async () => {
  publishRendererSession('SIGNED_IN', { user: { id: 'cite-me' }, access_token: 'fixture-only' } as Session)
  rpcs.length = 0
  setLocalePreference('en-US')
  await page.viewport(1000, 720)
  onSend.mockClear()
  host = document.createElement('div')
  host.style.cssText = 'position:absolute;left:24px;top:180px;width:640px'
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  root.unmount()
  for (const chatId of ['cite-room']) writeChatDraft('cite-me', chatId, { text: '', mentions: [] })
  host.remove()
  vi.restoreAllMocks()
  publishRendererSession('SIGNED_OUT', null)
})

it('pasting a deleted file link leaves the displayed recipients and wire recipients unchanged', async () => {
  const metadata = vi.spyOn(chatFileMetadata, 'fetch').mockResolvedValue({ status: 'gone', sha256: null })
  root.render(<LocalizationProvider><ComposerLinkNames account="cite-me"><ChatMessageComposer chatId="cite-room" currentUserId="cite-me"
    isGroupChat onSend={onSend} groupMembers={members} groupAgents={[]} />
    <Seed text="look " /></ComposerLinkNames></LocalizationProvider>)
  const input = page.getByTestId('chat-composer')
  const audience = page.getByTestId('composer-notification')
  await until('starting audience renders', () => audience.elements().length === 1)
  const original = audience.element().textContent
  await input.click()
  await userEvent.keyboard('{End}')
  const clipboard = new DataTransfer()
  clipboard.setData('text/plain', FILE)
  input.element().dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
  const status = page.getByTestId('composer-notification-status')
  const send = page.getByRole('button', { name: 'Send message', exact: true })
  await until('the editor resolved the denied link', () => input.element().querySelector('[data-unavailable=true]') != null)
  await until('settled preview after paste', () => audience.elements().length === 1 && status.elements().length === 0)
  const chip = input.element().querySelector<HTMLElement>('[data-unavailable=true]')
  expect(chip?.textContent).toBe('File unavailable')
  expect(chip?.title).toBe('Unavailable: removed, or you cannot see it')
  expect(input.element().textContent).not.toContain(FILE)
  expect(audience.element().textContent).toBe(original)
  await send.click()
  await until('the link was sent', () => onSend.mock.calls.length === 1)
  expect(metadata).toHaveBeenCalledWith(FILE.slice('gugu-file://'.length, FILE.indexOf('#')))
  expect(rpcs.filter(fn => fn !== 'preview_message_notifications')).toEqual([])
  expect(status.elements()).toHaveLength(0)
  expect(onSend.mock.calls[0]?.[0]).toContain(FILE)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual([])
})

it('sends a cite with no @ as an ordinary group message: its makers are not addressed, nothing is looked up', async () => {
  await mountWithCite()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[0]).toContain(FILE)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual([])
  expect(rpcs.filter(fn => fn !== 'preview_message_notifications')).toEqual([])
})

it('addresses whom an @ names beside a cite', async () => {
  const input = await mountWithCite()
  await input.click()
  await userEvent.keyboard('{End}@')
  const member = page.getByRole('option', { name: /Cite peer/ })
  await until('member picker result', () => member.elements().length === 1)
  await member.click()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-peer'])
})

it('sends comments on messages of members with no @ to no one in particular', async () => {
  const draft = sessionAnnotations.forConversation({ kind: 'chat', chatId: 'comment-room' })
  draft.clear()
  for (const authorId of ['cite-peer', 'cite-agent']) draft.add({ kind: 'message', messageId: `m-${authorId}`, authorId, authorName: authorId, text: 'the part', annotation: 'why?' })
  root.render(<LocalizationProvider><ChatMessageComposer chatId="comment-room" currentUserId="cite-me" isGroupChat onSend={onSend} groupMembers={members} /></LocalizationProvider>)
  const send = page.getByRole('button', { name: 'Send message', exact: true })
  await until('the comments can be sent alone', () => send.elements().length === 1 && !(send.element() as HTMLButtonElement).disabled)
  await send.click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual([])
  expect((onSend.mock.calls[0]?.[1] as { annotations?: unknown[] } | undefined)?.annotations).toHaveLength(2)
})

it('sends comments on a chat file with no @ to no one in particular', async () => {
  const draft = sessionAnnotations.forConversation({ kind: 'chat', chatId: 'file-comment-room' })
  draft.clear()
  draft.add({ kind: 'file', file: { name: 'notes.md', target: 'gugu-file://0b6f6c1e-58a4-4a39-9a37-3f1f4c7a2d10' }, places: [{ at: { lines: '3' } }], text: 'the part', annotation: 'why?' })
  root.render(<LocalizationProvider><ChatMessageComposer chatId="file-comment-room" currentUserId="cite-me" isGroupChat onSend={onSend} groupMembers={members} /></LocalizationProvider>)
  const send = page.getByRole('button', { name: 'Send message', exact: true })
  await until('the comment can be sent alone', () => send.elements().length === 1 && !(send.element() as HTMLButtonElement).disabled)
  await send.click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual([])
  expect(rpcs.filter(fn => fn !== 'preview_message_notifications')).toEqual([])
})
