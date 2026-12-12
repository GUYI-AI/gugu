import { useEffect, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { publishRendererSession } from '@/lib/sessionPublication'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { ComposerLinkNames } from '@/components/chat/ComposerLinkNames'
import { chatFileMetadata } from '@/lib/fileMetadataReplica'
import { ChatStoreProvider, useChatStore, useTextDraftStore, useDraftMentionsStore, useDraftAttachmentsStore } from '@/store/chatContext'
import { readChatDrafts, writeChatDraft } from '@/store/chatDraftStorage'
import { readComposer, writeComposer } from '../../../../../../../tests/support/composerEditor'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'

const editors = vi.hoisted(() => ({
  ids: [] as (string | null)[], read: Promise.resolve(), actors: [] as string[], failFiles: false,
}))
// The cited file's makers, as the workspace read answers them: its creator and its last editor.
vi.mock('@/lib/supabase', async (original) => {
  const actual = await original<typeof import('@/lib/supabase')>()
  const rpc = (fn: string, { p_as_user_id }: { p_as_user_id: string }) => {
    if (fn === 'preview_message_notifications') return Promise.resolve({ data: {
      directed: false, everyone: false, everyoneAccepted: false, recipientIds: ['cite-agent'],
      activeIds: ['cite-agent'], agentIds: ['cite-agent'], rawActiveCount: 1, blockedCount: 0,
    }, error: null })
    if (fn !== 'workspace_get_as') return Promise.reject(new Error(`unexpected rpc ${fn}`))
    editors.actors.push(p_as_user_id)
    return { select: () => ({ single: () => editors.read.then(() => ({ data: { created_by: editors.ids[0] ?? null, updated_by: editors.ids[1] ?? null }, error: editors.failFiles ? new Error('file missing or denied') : null })) }) }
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

async function mountWithCite(actor = 'cite-me') {
  root.render(<LocalizationProvider key={actor}><ChatMessageComposer chatId="cite-room" currentUserId={actor} isGroupChat onSend={onSend} groupMembers={members} />
    <Seed text={`look @[notes.md](${FILE}) `} /></LocalizationProvider>)
  const input = page.getByTestId('chat-composer')
  await until('the cited line is a pill in the editor', () => input.elements().length === 1 && input.element().querySelector(`[data-mention-id="${FILE}"]`) !== null)
  return input
}

beforeEach(async () => {
  publishRendererSession('SIGNED_IN', { user: { id: 'cite-me' }, access_token: 'fixture-only' } as Session)
  editors.read = Promise.resolve()
  editors.failFiles = false
  editors.actors.length = 0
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
  for (const chatId of ['cite-room', 'draft-room-b', 'draft-room-b-roundtrip']) writeChatDraft('cite-me', chatId, { text: '', mentions: [] })
  host.remove()
  vi.restoreAllMocks()
  publishRendererSession('SIGNED_OUT', null)
})

it('pasting a deleted file link leaves the displayed recipients and wire recipients unchanged', async () => {
  editors.failFiles = true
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
  expect(editors.actors, 'a normal link never looks up file authors').toEqual([])
  expect(status.elements()).toHaveLength(0)
  expect(onSend.mock.calls[0]?.[0]).toContain(FILE)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual([])
})

it('sends a cite with no @ to the members who made the file, not to the sender or to non-members', async () => {
  editors.ids = ['cite-agent', 'cite-peer']
  await mountWithCite()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[0]).toContain(FILE)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-agent', 'cite-peer'])
})

it('leaves a cite unaddressed when the sender is its only editor', async () => {
  editors.ids = ['cite-me']
  await mountWithCite()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual([])
})

it('lets an @ win over the cite', async () => {
  editors.ids = ['cite-agent']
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

it('keeps words typed while the cited files are read, and sends only what was there at send', async () => {
  editors.ids = ['cite-agent']
  let readDone = () => {}
  editors.read = new Promise<void>((resolve) => { readDone = resolve })
  const input = await mountWithCite()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await input.click()
  await userEvent.keyboard('{End}next thought')
  readDone()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[0]).not.toContain('next thought')
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-agent'])
  await until('the later words stay in the composer', () => input.element().textContent?.trim() === 'next thought')
})

// A comment on part of a member's message names its writer, the way a cited file names its makers.
function commentOn(chatId: string, ...authors: string[]) {
  const draft = sessionAnnotations.forConversation({ kind: 'chat', chatId })
  draft.clear()
  for (const authorId of authors) draft.add({ kind: 'message', messageId: `m-${authorId}`, authorId, authorName: authorId, text: 'the part', annotation: 'why?' })
}

it('sends comments with no @ to the members who wrote the commented messages, not to the sender or to non-members', async () => {
  commentOn('comment-room', 'cite-peer', 'cite-me', 'someone-who-left', 'cite-peer')
  root.render(<LocalizationProvider><ChatMessageComposer chatId="comment-room" currentUserId="cite-me" isGroupChat onSend={onSend} groupMembers={members} /></LocalizationProvider>)
  const send = page.getByRole('button', { name: 'Send message', exact: true })
  await until('the comments can be sent alone', () => send.elements().length === 1 && !(send.element() as HTMLButtonElement).disabled)
  await send.click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-peer'])
  expect((onSend.mock.calls[0]?.[1] as { annotations?: unknown[] } | undefined)?.annotations).toHaveLength(4)
})

it('lets an @ win over the comments', async () => {
  commentOn('comment-room-at', 'cite-peer')
  root.render(<LocalizationProvider><ChatMessageComposer chatId="comment-room-at" currentUserId="cite-me" isGroupChat onSend={onSend} groupMembers={members} /></LocalizationProvider>)
  const input = page.getByTestId('chat-composer')
  await until('composer', () => input.elements().length === 1)
  await input.click()
  await userEvent.keyboard('@')
  const member = page.getByRole('option', { name: /Cite agent/ })
  await until('member picker result', () => member.elements().length === 1)
  await member.click()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-agent'])
})

it('sends comments on a chat file with no @ to the members who made the file', async () => {
  editors.ids = ['someone-who-left', 'cite-peer']
  const draft = sessionAnnotations.forConversation({ kind: 'chat', chatId: 'file-comment-room' })
  draft.clear()
  draft.add({ kind: 'file', file: { name: 'notes.md', target: 'gugu-file://0b6f6c1e-58a4-4a39-9a37-3f1f4c7a2d10' }, places: [{ at: { lines: '3' } }], text: 'the part', annotation: 'why?' })
  root.render(<LocalizationProvider><ChatMessageComposer chatId="file-comment-room" currentUserId="cite-me" isGroupChat onSend={onSend} groupMembers={members} /></LocalizationProvider>)
  const send = page.getByRole('button', { name: 'Send message', exact: true })
  await until('the comment can be sent alone', () => send.elements().length === 1 && !(send.element() as HTMLButtonElement).disabled)
  await send.click()
  await until('sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-peer'])
})


it('uses the published startup identity and never borrows its file authors after an account switch', async () => {
  publishRendererSession('SIGNED_OUT', null)
  expect(page.getByTestId('chat-composer').elements()).toHaveLength(0)
  // The coordinator publishes BOOT_CANDIDATE before the keyed product can show a composer.
  publishRendererSession('BOOT_CANDIDATE', { user: { id: 'cite-me' }, access_token: 'fixture-only' } as Session)
  editors.ids = ['cite-agent']
  await mountWithCite()
  const send = page.getByRole('button', { name: 'Send message', exact: true })
  await send.click()
  await until('first visible draft sent to its file author', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-agent'])
  expect(editors.actors).toEqual(['cite-me'])

  let settle!: () => void
  editors.read = new Promise(resolve => { settle = resolve })
  editors.ids = ['cite-peer']
  publishRendererSession('SIGNED_IN', { user: { id: 'cite-next' }, access_token: 'fixture-only' } as Session)
  try {
    await mountWithCite('cite-next')
    await until('the new account reads the same file', () => editors.actors.includes('cite-next'))
    await send.click()
    expect(onSend).toHaveBeenCalledTimes(1)
  } finally { settle() }
  await until('new draft sent to its own file author', () => onSend.mock.calls.length === 2)
  expect(onSend.mock.calls[1]?.[1]?.toUserIds).toEqual(['cite-peer'])
  expect(editors.actors).toEqual(['cite-me', 'cite-next'])
})

function StatefulDrafts({ children }: { children: ReactNode }) {
  const base = useChatStore()
  const text = useTextDraftStore('cite-me')
  const mentions = useDraftMentionsStore('cite-me')
  const attachments = useDraftAttachmentsStore()
  return <ChatStoreProvider value={{ ...base, ...text, ...mentions, ...attachments }}>{children}</ChatStoreProvider>
}

function switchDraftRoom(chatId: string, seed?: string) {
  root.render(<LocalizationProvider key="draft-switch"><StatefulDrafts><div data-draft-test-room={chatId}><ChatMessageComposer chatId={chatId} currentUserId="cite-me"
    isGroupChat onSend={onSend} groupMembers={members} />
    {seed && <Seed text={seed} />}</div></StatefulDrafts></LocalizationProvider>)
}

async function beginDelayedFileSend() {
  editors.ids = ['cite-agent']
  const read = Promise.withResolvers<void>()
  editors.read = read.promise
  switchDraftRoom('cite-room', `look @[notes.md](${FILE}) `)
  const input = page.getByTestId('chat-composer')
  await until('the A file cite has rendered', () => input.elements().length === 1 && input.element().querySelector('[data-mention-id]') !== null)
  await appendDraftWords(input, 'context')
  const submitted = readComposer(input.element()).trim()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await until('the file authors request is pending', () => editors.actors.length > 0)
  expect(onSend).not.toHaveBeenCalled()
  return { input, submitted, release: read.resolve }
}

async function appendDraftWords(input: ReturnType<typeof page.getByTestId>, text: string) {
  await input.click()
  await userEvent.keyboard('{End}' + text)
  await until('the words render in the editor', () => input.element().textContent?.includes(text) === true)
}

it('does not copy A words into B when a delayed file send in A completes', async () => {
  const { input, release } = await beginDelayedFileSend()
  await appendDraftWords(input, 'only for A')
  switchDraftRoom('draft-room-b')
  await until('B starts empty', () => input.element().textContent?.trim() === '')
  release()
  await until('A was sent once', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[0]).not.toContain('only for A')
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-agent'])
  expect(input.element().textContent?.trim()).toBe('')
})

it('preserves new A words after A to B to A during a delayed file send', async () => {
  const { input, release } = await beginDelayedFileSend()
  switchDraftRoom('draft-room-b-roundtrip')
  await until('B starts empty', () => input.element().textContent?.trim() === '')
  switchDraftRoom('cite-room')
  await until('back in A', () => input.element().closest('[data-draft-test-room]')?.getAttribute('data-draft-test-room') === 'cite-room')
  expect(readComposer(input.element())).toBe('')
  await appendDraftWords(input, 'next thought')
  release()
  await until('the original draft was sent once', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]?.[0]).not.toContain('next thought')
  expect(onSend.mock.calls[0]?.[1]?.toUserIds).toEqual(['cite-agent'])
  expect(input.element().textContent?.trim()).toBe('next thought')
})

it.each([
  { scenario: 'without edits', edits: [] },
  { scenario: 'immediately after typing', edits: ['next'] },
  { scenario: 'after deleting the new text', edits: ['next', ''] },
])('reopens the unsent draft while the first file editor lookup is pending ($scenario)', async ({ edits }) => {
  const { input, submitted, release } = await beginDelayedFileSend()
  const old = input.element()
  const expected = [submitted, edits.at(-1)].filter(Boolean).join('\n')
  try {
    for (const edit of edits) writeComposer(old, edit)
    expect(readChatDrafts('cite-me').texts['cite-room']).toBe(expected)
    root.unmount()
    root = createRoot(host)
    expect(old.isConnected).toBe(false)
    const stored = readChatDrafts('cite-me').texts['cite-room']
    switchDraftRoom('cite-room')
    await until('a fresh store restores A from disk', () => input.elements().length === 1 && readComposer(input.element()).trim() === (stored ?? ''))
    expect(input.element()).not.toBe(old)
    expect(onSend).not.toHaveBeenCalled()
    expect({ stored, editor: readComposer(input.element()).trim() }).toEqual({ stored: expected, editor: expected })
  } finally { release() }
  await until('the held submission settles', () => onSend.mock.calls.length === 1)
})

it('keeps a new draft starting with the same citation and words, even on disk', async () => {
  const { input, submitted, release } = await beginDelayedFileSend()
  const next = submitted + ' again'
  writeComposer(input.element(), next)
  expect(readChatDrafts('cite-me').texts['cite-room']).toContain(next)
  release()
  await until('A is sent', () => onSend.mock.calls.length === 1 && !!host.querySelector('[data-sending=false]'))
  expect(onSend.mock.calls[0]?.[0]).toBe(submitted)
  expect(readComposer(input.element())).toBe(next)
  expect(readChatDrafts('cite-me').texts['cite-room']).toBe(next)
})

it('restores A exactly once after a failed author read and rejected enqueue, without touching B', async () => {
  const { input, submitted, release } = await beginDelayedFileSend()
  await appendDraftWords(input, 'only for A')
  expect(readComposer(input.element())).toBe('only for A')
  switchDraftRoom('draft-room-b')
  await until('B starts empty', () => readComposer(input.element()) === '')
  await appendDraftWords(input, 'only for B')
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  editors.failFiles = true
  onSend.mockRejectedValueOnce(new Error('enqueue refused'))
  release()
  await until('the rejected send settled', () => onSend.mock.calls.length === 1 && !!host.querySelector('[data-sending=false]'))
  expect(onSend.mock.calls[0]).toMatchObject([submitted, { toUserIds: [] }])
  expect(readComposer(input.element())).toBe('only for B')
  const recovered = submitted + '\nonly for A'
  expect(readChatDrafts('cite-me').texts).toMatchObject({ 'cite-room': recovered, 'draft-room-b': 'only for B' })
  for (const [key, value] of writes.mock.calls) {
    if (key === 'gugu.view-state:view:cite-me/cite-room/draft') expect(JSON.parse(value).value.text).toBe(recovered)
  }
  switchDraftRoom('cite-room')
  await until('A has one original and the new words', () => readComposer(input.element()) === recovered)
  switchDraftRoom('draft-room-b')
  await until('B still has only its own draft', () => readComposer(input.element()) === 'only for B')
})
