// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyManager as readModelNotify } from '@tanstack/react-query'
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
import { conversationLink, groupFileLink } from '@gugu/core/shared/ui/guguLink'
import { pillCite } from '@gugu/session-shared/markdown'
import { Markdown } from '../../../../apps/desktop/src/components/markdown/Markdown'
import { SurfaceShown } from '../../../../apps/desktop/src/lib/retainedSurface'
import { AuthContext } from '../../../../apps/desktop/src/store/auth'
import { ChatStoreProvider } from '../../../../apps/desktop/src/store/chatContext'
import { setPhoneHostLoader } from '../../../../apps/desktop/src/lib/phoneHost'
import { queryClient as attachmentQueryClient } from '../../../../apps/desktop/src/lib/replica'
import { publishDirectoryDevices, removeDeviceSessions, updateDeviceSessions } from '../../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory'

const ME = '11111111-1111-4111-8111-111111111111'
const ALICE = '22222222-2222-4222-8222-222222222222'
const CHAT = '33333333-3333-4333-8333-333333333333'
const MESSAGE = '44444444-4444-4444-8444-444444444444'
const DOC = '55555555-5555-4555-8555-555555555555'
const GONE = '77777777-7777-4777-8777-777777777777'
const TOPIC = '88888888-8888-4888-8888-888888888888'
const SOURCE = '99999999-9999-4999-8999-999999999999'

const AGENT = '66666666-6666-4666-8666-666666666666'
const AGENT_CHAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const REMOTE_SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const HERE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const SERVER = 'ffffffff-ffff-4fff-8fff-ffffffffffff'

/** The account's machines as the session directory holds them: each read (its live list in) unless `reading`. */
function machines(rows: { id: string; sessions?: { conversationId: string; title: string }[]; reading?: boolean }[]) {
  publishDirectoryDevices(rows.map(({ id }) => ({ device_id: id, label: id.slice(0, 4), is_online: true, capabilities: {}, session_digest: [] })) as never)
  for (const { id, sessions = [], reading = false } of rows) updateDeviceSessions(id, { projects: [], sessions: sessions as never, cached: false, loading: reading, error: null })
}

const mocks = vi.hoisted(() => ({ fileMetadata: vi.fn(), getMessageById: vi.fn() }))
vi.mock('@/platform', () => ({ platform: { kind: 'web' } }))
const { openPhoneLink } = vi.hoisted(() => ({ openPhoneLink: vi.fn(async (_target: unknown, _source?: unknown) => ({ kind: 'opened' })) }))
vi.mock('@/components/appSlot/phoneAppHost', () => ({ openPhoneLink }))
vi.mock('../../../../apps/desktop/src/lib/fileAccess', () => ({ fileMetadata: mocks.fileMetadata }))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({ chatService: { getMessageById: mocks.getMessageById } }))
vi.mock('../../../../apps/desktop/src/lib/readableTopic', async () => {
  const { replica } = await import('../../../../apps/desktop/src/lib/replica')
  return {
    readableTopic: replica({
      name: 'readableTopic',
      scope: 'account',
      read: async (_owner: string, _chatId: string) => null,
    }),
  }
})
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Markdown loads the pill on first use; load it once here so a busy run does not spend a case's wait on compiling it.
beforeAll(async () => { await import('../../../../apps/desktop/src/components/markdown/LinkPill') })
// The renderer entry registers this in the app (main.tsx); the mock above stands in for the host.
setPhoneHostLoader(() => import('../../../../apps/desktop/src/components/appSlot/phoneAppHost'))

let container: HTMLDivElement
let root: Root
beforeEach(() => { readModelNotify.setScheduler((callback) => { callback() }); queryClient.clear(); followRendererSession('SIGNED_IN', ME);
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  attachmentQueryClient.clear()
  publishDirectoryDevices([]); removeDeviceSessions(HERE); removeDeviceSessions(SERVER)
  vi.clearAllMocks()
})

async function render(content: string, trust: 'chat' | 'document' = 'chat', surface: 'chat' | 'bare' = 'chat', mentionMarker?: string, messageChat?: string, shown = true, listed: object[] = []) {
  const store = { chatsRead: true,
    chats: [{ id: CHAT, name: 'Design review', kind: 'group' }, { id: TOPIC, name: 'Launch', kind: 'topic' }, { id: AGENT_CHAT, name: '', kind: 'dm', peer_user_id: AGENT }, ...listed],
    identitiesById: { [ALICE]: { id: ALICE, display_name: 'Alice', type: 'human' }, [AGENT]: { id: AGENT, display_name: 'Helper', type: 'agent' } } }
  const markdown = createElement(Markdown, { trust, content, mentionMarker, messageChat })
  await act(async () => {
    root.render(surface === 'bare' ? markdown : createElement(AuthContext.Provider, { value: { user: { id: ME } } as never },
      createElement(ChatStoreProvider, { value: store as never }, createElement(SurfaceShown, { shown, children: markdown }))))
  })
}
// Pills load lazily and then read: wait for both.
const settle = (check: () => void) => vi.waitFor(async () => { await act(async () => { await vi.dynamicImportSettled() }); check() }, { timeout: 10000 })
const pills = () => [...container.querySelectorAll<HTMLAnchorElement>('a.gg-md-mention')]

describe('a message Cite composed reads as it was written', () => {
  it("draws a chat folder file's cite as the pill to its lines, and a computer file's as its quote and its path", async () => {
    mocks.fileMetadata.mockResolvedValue({ status: 'ready', revision: { source: 'managed-object', file_name: 'pricing.txt', content_type: 'text/plain', size_bytes: 120 } })
    const target = groupFileLink(DOC, { at: { lines: '2' } })
    // Word for word what Cite drafts (selectionCite): a pill per place, named by the file and its lines.
    const folder = pillCite('', [{ label: 'pricing.txt (Line 2)', target }]).draft
    const computer = '> Pro: 99 a month, 5 seats included\n\nnotes.txt (Line 2): /home/me/notes.txt'
    await render(`${folder}\n\n${computer}`)
    await settle(() => expect(pills()).toHaveLength(1))
    expect(pills()[0]!.getAttribute('href')).toBe(target)
    expect(pills()[0]!.textContent).toContain('pricing.txt')
    expect(container.querySelector('blockquote')?.textContent).toContain('Pro: 99 a month, 5 seats included')
    expect(container.textContent).toContain('notes.txt (Line 2): /home/me/notes.txt')
  })
})

describe('chat link pills, drawn in place', () => {
  it('draws a file link as the file pill with the file name, in the sentence; it is not an @ mention', async () => {
    mocks.fileMetadata.mockResolvedValue({ status: 'ready', revision: { source: 'managed-object', file_name: 'plan.pdf', content_type: 'application/pdf', size_bytes: 2048 } })
    await render(`see [the spec](${groupFileLink(DOC)}) before Friday`)
    await settle(() => expect(pills()[0]?.textContent).toBe('plan.pdf'))
    expect(mocks.fileMetadata).toHaveBeenCalledWith(DOC)
    // Only an @ pill copies back as `@[name](link)` (hookFilePillCopy); a link pill copies as its words.
    expect(pills()[0]?.dataset.mentionKind).toBe('link')
    expect(pills()[0]?.querySelector('.gg-md-mention-icon')).not.toBeNull()
    expect(container.querySelector('p')?.textContent).toBe('see plan.pdf before Friday')
  })

  // Owner 2026-11-16: one pill for every kind, told apart by one line mark; never a face, and no mark on what cannot open.
  it('draws a group or topic link as its name with its mark, and greys one this window does not list', async () => {
    await render(`in [here](${conversationLink(CHAT)}), [there](${conversationLink(TOPIC)}) and [elsewhere](${conversationLink(SOURCE)})`)
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['Design review', 'Launch', '聊天不可用']))
    expect(pills().map(pill => !!pill.querySelector('.gg-md-mention-icon svg'))).toEqual([true, true, false])
    expect(pills().map(pill => pill.dataset.unavailable)).toEqual([undefined, undefined, 'true'])
    expect(container.querySelector('a.gg-md-mention img')).toBeNull()
  })

  it('names a direct chat with an agent by the agent (that chat has no name of its own), and a task link by its title', async () => {
    // This computer's list is in the directory too (the signed-in shell keeps it live there).
    machines([{ id: HERE, sessions: [{ conversationId: SESSION, title: 'Fix the login' }] }])
    await render(`ask [it](${conversationLink(AGENT_CHAT)}) about [the task](gugu://session/${SESSION}) or [that one](gugu://session/cccccccc-cccc-4ccc-8ccc-cccccccccccc)`)
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['Helper', 'Fix the login', '智能体不可用']))
    expect(pills().map(pill => !!pill.querySelector('.gg-md-mention-icon svg'))).toEqual([true, true, false])
  })

  // Owner 2026-11-27: `session:` and the first 8+ characters in a message is the same pill, matched among the reader's sessions.
  it('draws session:<prefix> in a message as the task pill; several offer the candidates; a link names its task whole', async () => {
    const TWIN = 'bbbbbbbb-0000-4bbb-8bbb-bbbbbbbbbbbb'
    machines([{ id: HERE, sessions: [{ conversationId: SESSION, title: 'Fix the login' }] }, { id: SERVER, sessions: [{ conversationId: REMOTE_SESSION, title: 'Deploy docs' }] }])
    await render('lane session:dddddddd, and gugu://session/dddddddd', 'chat', 'chat', undefined, CHAT)
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['Deploy docs', '智能体不可用']))
    await act(async () => { pills()[0]!.click() })
    await vi.waitFor(() => expect(openPhoneLink).toHaveBeenCalledTimes(1))
    expect(openPhoneLink.mock.calls[0]![0]).toMatchObject({ kind: 'session', sessionId: REMOTE_SESSION })
    machines([{ id: HERE, sessions: [{ conversationId: SESSION, title: 'Fix the login' }, { conversationId: TWIN, title: 'Fix the logout' }] }])
    await render('lane session:bbbbbbbb', 'chat', 'chat', undefined, CHAT)
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['2 个智能体']))
  })

  // A task on another machine of the account is named the way a click finds it: by the session directory.
  it('names a task link on another machine by its title, and keeps the words while a machine is still being read', async () => {
    machines([{ id: HERE }, { id: SERVER, sessions: [{ conversationId: REMOTE_SESSION, title: 'Deploy docs' }] }])
    await render(`see [the lane](gugu://session/${REMOTE_SESSION}) and [that one](gugu://session/cccccccc-cccc-4ccc-8ccc-cccccccccccc)`)
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['Deploy docs', '智能体不可用']))
    machines([{ id: HERE }, { id: SERVER, reading: true }])
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['the lane', 'that one']))
    expect(pills().map(pill => pill.dataset.unavailable)).toEqual([undefined, undefined])
  })

  it('draws an @agent mention as the same bold name as an @person mention, with no agent mark', async () => {
    const marker = '#ggm-test-marker'
    await render(`[@Helper](${marker}) and [@Alice](${marker}) look`, 'chat', 'chat', marker)
    const mentions = [...container.querySelectorAll<HTMLElement>('[data-mention]')]
    expect(mentions.map(mention => mention.textContent)).toEqual(['@Helper', '@Alice'])
    expect(mentions.map(mention => !!mention.querySelector('svg'))).toEqual([false, false])
  })

  it('names a message that is an attachment as a quote does, by its kind and file, not its envelope', async () => {
    mocks.getMessageById.mockResolvedValue({ id: MESSAGE, chat_id: CHAT, sender_user_id: ALICE, content: '[附件] plan.pdf (application/pdf)\n[Size] 2048\n[Kind] file', content_type: 'attachment', retracted_at: null })
    await render(`[the file](${conversationLink(CHAT, MESSAGE)})`)
    await settle(() => expect(pills()[0]?.textContent).toBe('Alice：[文件] plan.pdf'))
  })

  // The label is the message as quoteLineText writes it (an image: [图片]); a click still opens the attachment's file (an image: the viewer), and goes to any other message.
  it('opens the file of a message that is an attachment, and goes to any other message', async () => {
    const TEXT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    mocks.getMessageById.mockImplementation(async (id: string) => id === MESSAGE
      ? { id: MESSAGE, chat_id: CHAT, sender_user_id: ALICE, content: '[附件] shot.png (image/png)\n[Size] 2048\n[Kind] image', content_type: 'attachment', file_item_id: DOC, retracted_at: null }
      : { id: TEXT, chat_id: CHAT, sender_user_id: ALICE, content: 'Ship it', retracted_at: null })
    await render(`[the shot](${conversationLink(CHAT, MESSAGE)}) [the decision](${conversationLink(CHAT, TEXT)})`)
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['Alice：[图片]', 'Alice：Ship it']))
    await act(async () => { pills()[0]!.click() })
    await vi.waitFor(() => expect(openPhoneLink).toHaveBeenCalledTimes(1))
    expect(openPhoneLink.mock.calls[0]![0]).toMatchObject({ kind: 'file', itemId: DOC })
    expect(openPhoneLink.mock.calls[0]![1]).toMatchObject({ message: { id: MESSAGE } })
    await act(async () => { pills()[1]!.click() })
    await vi.waitFor(() => expect(openPhoneLink).toHaveBeenCalledTimes(2))
    expect(openPhoneLink.mock.calls[1]![0]).toMatchObject({ kind: 'chat', chatId: CHAT, messageId: TEXT })
  })

  it('draws a message link as sender：its first words, showing the link\'s words until the read answers', async () => {
    let answer!: (row: unknown) => void
    mocks.getMessageById.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await render(`as agreed in [the decision](${conversationLink(CHAT, MESSAGE)})`)
    await settle(() => expect(mocks.getMessageById).toHaveBeenCalledWith(MESSAGE, ME, expect.any(AbortSignal)))
    expect(pills()[0]?.textContent).toBe('the decision')
    expect(pills()[0]?.dataset.unavailable).toBeUndefined()
    await act(async () => answer({ id: MESSAGE, chat_id: CHAT, sender_user_id: ALICE, content: 'Ship the blue header today, keep the old footer', retracted_at: null }))
    await settle(() => expect(pills()[0]?.textContent).toBe('Alice：Ship the blue header tod…'))
  })

  // A pill sits in message text, and words picked there are quoted to others: it says the person's own name.
  it('names a person by their own name in a direct-chat and a message pill, never by my alias for them', async () => {
    const direct = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    queryClient.setQueryData(['contactAliases', ME], { [ALICE]: 'MY-PRIVATE-ALIAS' })
    mocks.getMessageById.mockResolvedValue({ id: MESSAGE, chat_id: CHAT, sender_user_id: ALICE, content: 'ship it today', content_type: 'text' })
    await render(`ask ${conversationLink(direct)} and ${conversationLink(CHAT, MESSAGE)}`, 'chat', 'chat', undefined, undefined, true,
      [{ id: direct, name: '', kind: 'dm', peer_user_id: ALICE, peer_alias: 'MY-PRIVATE-ALIAS' }])
    await settle(() => expect(container.textContent).toContain('Alice：ship it today'))
    const range = document.createRange()
    range.selectNodeContents(container)
    // A selection has one range: whatever an earlier file left in this window would keep this one out.
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
    expect(getSelection()!.toString()).toContain('ask Alice and Alice：ship it today')
    expect(getSelection()!.toString()).not.toContain('MY-PRIVATE-ALIAS')
    getSelection()!.removeAllRanges()
  })

  it('greys a link whose read cannot show it, keeping its words', async () => {
    mocks.fileMetadata.mockResolvedValue({ status: 'gone', sha256: null })
    mocks.getMessageById.mockResolvedValue(null)
    await render(`[old notes](${groupFileLink(GONE)}) [elsewhere](${conversationLink(CHAT, MESSAGE)})`)
    await settle(() => expect(pills().map(pill => pill.dataset.unavailable)).toEqual(['true', 'true']))
    expect(pills().map(pill => pill.textContent)).toEqual(['old notes', '消息不可用'])
    // Gone reads the same for a deleted file and one in a chat this account is not in: one line says both.
    expect(pills()[0]?.title).toBe('不可用：已删除，或你无权查看')
    expect(pills()[1]?.title).toBe('不可用：已删除，或你无权查看')
  })

  it('says what an unreadable bare link is, never its id', async () => {
    mocks.fileMetadata.mockResolvedValue({ status: 'gone', sha256: null })
    await render(`see ${groupFileLink(GONE)}`)
    await settle(() => expect(pills().map(pill => pill.dataset.unavailable)).toEqual(['true']))
    expect(pills().map(pill => pill.textContent)).toEqual(['文件不可用'])
  })

  it('a file and a message read before whose reads again fail keep their names, greyed with the reason (❌ drawn as current)', async () => {
    mocks.fileMetadata.mockResolvedValue({ status: 'ready', revision: { source: 'managed-object', file_name: 'plan.pdf', content_type: 'application/pdf', size_bytes: 2048 } })
    mocks.getMessageById.mockResolvedValue({ id: MESSAGE, chat_id: CHAT, sender_user_id: ALICE, content: 'Ship it', retracted_at: null })
    await render(`[the spec](${groupFileLink(DOC)}) [the decision](${conversationLink(CHAT, MESSAGE)})`)
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['plan.pdf', 'Alice：Ship it']))
    expect(pills().map(pill => pill.dataset.unavailable)).toEqual([undefined, undefined])
    mocks.fileMetadata.mockRejectedValue(new Error('offline'))
    mocks.getMessageById.mockRejectedValue(new Error('offline'))
    await act(async () => { await queryClient.refetchQueries({ type: 'active' }).catch(() => undefined) })
    await settle(() => expect(pills().map(pill => pill.dataset.unavailable)).toEqual(['true', 'true']))
    expect(pills().map(pill => pill.textContent)).toEqual(['plan.pdf', 'Alice：Ship it'])
  })

  it('keeps its pills when the chat is left and opened again, and lets go of them when the message changes', async () => {
    mocks.fileMetadata.mockResolvedValue({ status: 'ready', revision: { source: 'managed-object', file_name: 'plan.pdf', content_type: 'application/pdf', size_bytes: 2048 } })
    const links = `[the spec](${groupFileLink(DOC)}) [the decision](${conversationLink(CHAT)})`
    const draw = (content: string, shown: boolean) => render(content, 'chat', 'chat', undefined, undefined, shown)
    await draw(links, true)
    await settle(() => expect(pills().map(pill => pill.textContent)).toEqual(['plan.pdf', 'Design review']))
    const drawn = pills()
    await draw(links, false)
    await draw(links, true)
    expect(pills()).toEqual(drawn)
    await draw('edited', true)
    expect(container.textContent).toBe('edited')
  })

  it('keeps the plain link where nobody is signed in and no chat list is read', async () => {
    await render(`[the spec](${groupFileLink(DOC)}) [the decision](${conversationLink(CHAT, MESSAGE)})`, 'chat', 'bare')
    await act(async () => { await vi.dynamicImportSettled() })
    expect(pills()).toHaveLength(0)
    expect([...container.querySelectorAll('a')].map(a => a.textContent)).toEqual(['the spec', 'the decision'])
    expect(mocks.fileMetadata).not.toHaveBeenCalled()
    expect(mocks.getMessageById).not.toHaveBeenCalled()
  })

  it('leaves web links, task links and document Markdown as links', async () => {
    await render('[site](https://example.com) [step](gugu-session://S1?message=turn%3A2)')
    expect(pills()).toHaveLength(0)
    await render(`[the spec](${groupFileLink(DOC)})`, 'document')
    expect(pills()).toHaveLength(0)
    expect(mocks.fileMetadata).not.toHaveBeenCalled()
  })
})
