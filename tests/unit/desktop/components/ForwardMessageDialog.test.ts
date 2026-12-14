// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ForwardMessageDialog } from '../../../../apps/desktop/src/components/chat/ForwardMessageDialog'
import { forwardPreview, sendableConversations, sendablePeople } from '../../../../apps/desktop/src/components/chat/forwardMessageUtils'
import { pickSections } from '../../../../apps/desktop/src/lib/pick/pickSections'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import messagingZhCN from '../../../../apps/desktop/src/i18n/locales/zh-CN/messaging'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import * as shell from '@/hooks/useMobileShell'
import { DevicesContext } from '@/store/devicesContext'
import { ToastContext } from '@/components/toastContext'
import { unread } from '../../../support/testHarness'

// The note's editor and @ are the composer's (ForwardNoteEditor); here it is a plain field saying which chat it may @ in,
// addressing `noteAudience.ids` there.
const noteAudience = vi.hoisted(() => ({ ids: ['agent-1'] }))
vi.mock('../../../../apps/desktop/src/components/chat/ForwardNoteEditor', async () => {
  const { createElement: h } = await import('react')
  return { ForwardNoteEditor: ({ chat, onChange }: { chat: ChatItem | null; onChange: (note: { text: string; toUserIds: string[] }) => void }) =>
    h('input', { 'data-testid': 'forward-note', 'data-mention-chat': chat?.id ?? '',
      onChange: (event: { target: { value: string } }) => onChange({ text: event.target.value, toUserIds: chat ? noteAudience.ids : [] }) }) }
})
// A person picked is their private chat once sending begins: here a fixed one, so the page's own steps are what is tested.
const resolved = vi.hoisted(() => ({ ids: (ids: readonly string[]) => ids.map((id) => id.replace(/^person:/, 'dm-')) }))
vi.mock('../../../../apps/desktop/src/components/chat/useResolveTargets', () => ({ useResolveTargets: () => async (ids: readonly string[]) => resolved.ids(ids) }))
/** The rosters this device holds (`heldRoster`): which group each member is in, as the several-forward sheet hints it. */
const heldRosters = vi.hoisted(() => new Map<string, string[]>())
const freshRoster = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/rosterChanges', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/rosterChanges')>(),
  rosterCell: freshRoster,
  heldRoster: (_viewer: string, chatId: string) => {
    const ids = heldRosters.get(chatId)
    return ids && { chat_id: chatId, v: 1, seats: ids.map(user_id => ({ user_id, role: null, type: 'agent', listen_mode: null })) }
  },
}))
function chat(overrides: Partial<ChatItem> = {}): ChatItem {
  return {
    id: 'chat-x',
    kind: 'dm',
    status: 'active',
    name: 'Chat X',
    created_at: '2026-01-01T00:00:00.000Z',
    last_message_at: null,
    last_message_preview: null,
    ...unread(0),
    pinned_message_id: null,
    last_read_seq: 0,
    next_message_seq: 1,
    ...overrides,
  }
}
function message(overrides: Partial<MessageItem> = {}): MessageItem {
  return {
    id: 'msg-1',
    chat_id: 'src',
    sender_user_id: 'u1',
    to_user_ids: null,
    seq: 1,
    content: 'hello world',
    content_type: 'text',
    reply_to_message_id: null,
    retracted_at: null,
    created_at: '2026-06-15T00:00:00.000Z',
    reactions: [],
    is_mine: false,
    delivered: true,
    delivery_status: null,
    ...overrides,
  }
}
describe('forward helpers', () => {
  it('forwardPreview labels non-text content and falls back for empty', () => {
    expect(messagingZhCN.forward.preview).toEqual({
      attachment: '[附件]',
      card: '[卡片]',
      empty: '[空消息]',
    })
    const labels = { attachment: '[attachment]', card: '[card]', empty: '[empty message]' }
    expect(forwardPreview({ content: 'hi', content_type: 'text' }, labels)).toBe('hi')
    expect(forwardPreview({ content: null, content_type: 'attachment' }, labels)).toBe('[attachment]')
    expect(forwardPreview({ content: '{}', content_type: 'card' }, labels)).toBe('[card]')
    expect(forwardPreview({ content: '   ', content_type: 'text' }, labels)).toBe('[empty message]')
  })
  type Query = Omit<Parameters<typeof sendableConversations>[1], 'empty'>
  const rows = (chats: ChatItem[], q: Query, query = '') => pickSections([{ id: 'chats', items: sendableConversations(chats, { ...q, empty: query !== '' }) }], query).flatMap((s) => s.rows)
  const ids = (chats: ChatItem[], query = '', sourceChatId = 'src', displayName = (item: ChatItem) => item.name ?? '') =>
    rows(chats, { ownerId: 'me', sourceChatId, displayName, identitiesById: {}, profilesById: {} }, query).map((row) => row.item.id)
  it('searches by the current canonical name: a peer renamed is found by the new name only', () => {
    const identities: Record<string, string> = { 'user-a': 'Alpha' }
    const chats = [
      chat({ id: 'src', name: '', peer_user_id: 'source-user', last_message_at: '2026-01-02T00:00:00Z' }),
      chat({ id: 'a', name: '', peer_user_id: 'user-a', last_message_at: '2026-01-02T00:00:00Z' }),
      chat({ id: 'b', kind: 'group', name: 'Beta Group' }),
    ]
    const displayName = (item: ChatItem) => item.kind === 'group' ? item.name : (identities[item.peer_user_id ?? ''] ?? '')
    expect(ids(chats, '', 'src', displayName)).toEqual(['a', 'b'])
    expect(ids(chats, 'alph', 'src', displayName)).toEqual(['a'])
    identities['user-a'] = 'Renamed Peer'
    expect(ids(chats, 'alph', 'src', displayName)).toEqual([])
    expect(ids(chats, 'renamed', 'src', displayName)).toEqual(['a'])
    expect(ids(chats, 'beta group', 'src', displayName)).toEqual(['b'])
  })
  it('lists as the chat list does: pinned first, then the latest; an empty private chat only when searched', () => {
    const chats = [
      chat({ id: 'old', kind: 'group', name: 'Old', last_message_at: '2026-09-02T00:00:00Z' }),
      chat({ id: 'new', name: 'New', last_message_at: '2026-09-20T00:00:00Z' }),
      chat({ id: 'empty', name: 'Never talked' }),
      chat({ id: 'pinned', name: 'Pinned', last_message_at: '2026-08-01T00:00:00Z', is_pinned: true }),
    ]
    const q = { ownerId: 'me', sourceChatId: '', displayName: (item: ChatItem) => item.name ?? '', identitiesById: {}, profilesById: {} }
    expect(rows(chats, q).map((row) => row.item.id)).toEqual(['pinned', 'new', 'old'])
    expect(rows(chats, q, 'never').map((row) => row.item.id)).toEqual(['empty'])
    expect(rows(chats, { ...q, drafts: { empty: 'half' } }).map((row) => row.item.id)).toContain('empty')
  })
  it('offers an empty known human DM, not an empty agent DM or an unresolved peer', () => {
    const peer = { type: 'human' as const, avatar: null, display_name: 'Friend' }
    const chats = [
      chat({ id: 'human', peer_user_id: 'friend' }),
      chat({ id: 'agent', peer_user_id: 'bot' }),
      chat({ id: 'unknown', peer_user_id: 'unknown' }),
    ]
    const q = { ownerId: 'me', displayName: (item: ChatItem) => item.id,
      identitiesById: { friend: peer, bot: { ...peer, type: 'agent' as const } }, profilesById: {} }
    expect(sendableConversations(chats, q).map((item) => item.id)).toEqual(['human'])
  })
  it('nests topics under their group; a search lists a topic on its own, its group named; a topic of the source stands alone', () => {
    const chats = [
      chat({ id: 'src', kind: 'group', name: 'Source' }),
      chat({ id: 'g', kind: 'group', name: 'Design' }),
      chat({ id: 'g-t', kind: 'topic', name: 'Icons', source_chat_id: 'g' }),
      chat({ id: 'src-t', kind: 'topic', name: 'Launch', source_chat_id: 'src' }),
      chat({ id: 'd', kind: 'dm', name: '', peer_user_id: 'u-a', last_message_at: '2025-01-01T00:00:00Z' }),
    ]
    const name = (item: ChatItem) => item.kind === 'dm' ? 'Alpha' : item.name ?? ''
    const shape = (query: string) => rows(chats, { ownerId: 'me', sourceChatId: 'src', displayName: name, identitiesById: {}, profilesById: {} }, query)
      .map(({ item, topics }) => ({ id: item.id, hint: item.hint, topics: topics.map((topic) => topic.id) }))
    expect(shape('')).toEqual([
      { id: 'g', hint: undefined, topics: ['g-t'] },
      { id: 'src-t', hint: undefined, topics: [] },
      { id: 'd', hint: undefined, topics: [] },
    ])
    expect(shape('icon')).toEqual([{ id: 'g-t', hint: 'Design', topics: [] }])
  })
  it('offers friends and own agents with no conversation listed; not someone else\'s agent, a removed one, or oneself', () => {
    const contact = (patch: Partial<ContactUser>): ContactUser => ({ id: 'x', display_name: 'X', avatar: null, type: 'human', ...patch })
    const contacts = [
      contact({ id: 'me', display_name: 'Me' }),
      contact({ id: 'talked', display_name: 'Talked' }),
      contact({ id: 'quiet', display_name: 'Quiet', alias: 'Q' }),
      contact({ id: 'mine', display_name: 'My bot', type: 'agent', owner_user_id: 'me' }),
      contact({ id: 'theirs', display_name: 'Their bot', type: 'agent', owner_user_id: 'other' }),
      contact({ id: 'left', display_name: 'Left', removed_at: '2026-10-01T00:00:00Z' }),
    ]
    const people = (query = '') => pickSections([
      { id: 'chats', items: sendableConversations([chat({ id: 'c', peer_user_id: 'talked', last_message_at: '2026-01-01T00:00:00Z' })], { ownerId: 'me', displayName: () => 'Talked', identitiesById: {}, profilesById: {} }) },
      { id: 'people', items: sendablePeople(contacts, { ownerId: 'me', profilesById: {} }) },
    ], query).filter((s) => s.id === 'people').flatMap((s) => s.rows.map((row) => row.item.id))
    expect(people()).toEqual(['person:quiet', 'person:mine'])
    expect(people('q')).toEqual(['person:quiet'])
    expect(people('quiet'), 'by the name under the remark too').toEqual(['person:quiet'])
  })
})
let container: HTMLDivElement
let root: Root
async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  heldRosters.clear()
  freshRoster.mockReset()
  noteAudience.ids = ['agent-1']
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})
const click = (el: Element | null) => act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve() })
const $ = (selector: string) => document.body.querySelector(selector)
async function open(props: { desktopDevice?: boolean; messages?: MessageItem[]; preview?: string; chats?: ChatItem[]; contacts?: ContactUser[]; contactsStatus?: 'loading' | 'error' | 'ready'; onForward: (...args: never[]) => Promise<void>; onClose?: () => void; toast?: () => void }) {
  await act(async () => {
    const dialog = createElement(ForwardMessageDialog, {
      messages: props.messages ?? [message({ chat_id: 'src' })],
      preview: props.preview,
      chats: props.chats ?? [chat({ id: 'src', name: 'Source' }), chat({ id: 'a', name: 'Alpha', last_message_at: '2026-06-02T00:00:00Z' }), chat({ id: 'b', name: 'Beta', last_message_at: '2026-06-01T00:00:00Z' })],
      contacts: props.contacts, contactsStatus: props.contactsStatus, ownerId: 'me', sourceChatId: 'src', onForward: props.onForward as never, onClose: props.onClose ?? vi.fn(),
    })
    const device = {
      device_id: 'desk', machine_id: 'system', label: 'Studio Mac', hostname: 'Studio Mac', platform: 'darwin',
      status: 'online', last_seen_at: '', is_online: true, is_current_device: true, capabilities: { terminals: [], runtimes: [] },
    }
    const withToast = createElement(ToastContext.Provider, { value: { toast: props.toast ?? vi.fn() } }, dialog)
    root.render(props.desktopDevice ? createElement(DevicesContext.Provider, { value: { devices: [device] } as never }, withToast) : withToast)
  })
  await flush()
}
const sentTo = () => [...document.body.querySelectorAll('[data-forward-to]')].map((el) => (el as HTMLElement).dataset.forwardTo)
async function typeNote(text: string) {
  const note = $('[data-testid="forward-note"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, text)
    note.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('ForwardMessageDialog: whom, then the send', () => {
  it('goes straight to the send with one tap: to whom, one line of what, then 发送', async () => {
    const onForward = vi.fn(async () => {})
    const onClose = vi.fn()
    await open({ onForward, onClose })
    expect($('[data-pick-row="src"]')).toBeNull()
    expect($('[data-testid="forward-confirm"]')).toBeNull()
    await click($('[data-pick-row="a"]'))
    expect(sentTo()).toEqual(['a'])
    expect($('[data-testid="forward-preview"]')!.textContent).toContain('详情')
    await click($('[data-testid="forward-send"]'))
    await flush()
    expect(onForward).toHaveBeenCalledWith(['a'], { text: '', toUserIds: [] }, expect.any(Function))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('with no one to offer and the contacts not read yet, says so; nobody is said only once they are', async () => {
    const said = () => ['暂无可转发的对话', '加载中', '加载失败'].filter(text => document.body.textContent!.includes(text))
    const none = { onForward: vi.fn(async () => {}), chats: [chat({ id: 'src', name: 'Source' })], contacts: [] }
    await open({ ...none, contactsStatus: 'loading' })
    expect(said()).toEqual(['加载中'])
    await open({ ...none, contactsStatus: 'error' })
    expect(said()).toEqual(['加载失败'])
    await open({ ...none, contactsStatus: 'ready' })
    expect(said()).toEqual(['暂无可转发的对话'])
  })

  it('offers a friend with no conversation under 个人; sending reaches the private chat it opens, and unticks the friend', async () => {
    const onForward = vi.fn(async (_ids: string[], _note: unknown, sent: (chatId: string) => void) => { sent('dm-u9') })
    await open({ onForward, contacts: [{ id: 'u9', display_name: 'Nine', avatar: null, type: 'human' }] })
    expect($('[data-pick-section="people"]')!.textContent).toContain('个人')
    await click($('[data-pick-row="person:u9"]'))
    expect(sentTo()).toEqual(['person:u9'])
    expect($('[data-testid="forward-confirm"]')!.textContent).toContain('Nine')
    await click($('[data-testid="forward-send"]'))
    await flush()
    expect(onForward).toHaveBeenCalledWith(['dm-u9'], { text: '', toUserIds: [] }, expect.any(Function))
  })

  it('draws a group\'s latest topics and 「更多话题」 for the rest; pressing it draws them all', async () => {
    const topics = Array.from({ length: 5 }, (_, i) => chat({ id: `t${i}`, kind: 'topic', name: `T${i}`, source_chat_id: 'g', last_message_at: `2026-06-0${i + 1}T00:00:00Z` }))
    await open({ onForward: vi.fn(async () => {}), chats: [chat({ id: 'g', kind: 'group', name: 'G' }), ...topics] })
    expect($('[data-pick-row="t4"]')).toBeNull()
    await click($('[data-pick-disclosure="g"]'))
    expect(['t4', 't3', 't2', 't1'].map((id) => !!$(`[data-pick-row="${id}"]`))).toEqual([true, true, true, false])
    expect($('[data-pick-more-topics="g"]')!.textContent).toBe('更多话题（2）')
    await click($('[data-pick-more-topics="g"]'))
    expect($('[data-pick-row="t0"]')).not.toBeNull()
    expect($('[data-pick-more-topics="g"]')).toBeNull()
  })

  const typeSearch = (text: string) => act(async () => {
    const field = $('[data-testid="forward-message-dialog"] input') as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const key = (name: string) => act(async () => { $('[data-testid="forward-message-dialog"] input')!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
  const shown = () => [...document.body.querySelectorAll('[data-pick-section]')].map((el) => [el.getAttribute('data-pick-section'), ...[...el.querySelectorAll('[data-pick-row]')].map((row) => row.getAttribute('data-pick-row'))])
  const inGroup = [chat({ id: 'src', kind: 'group', name: 'Team' }), chat({ id: 'src-a', kind: 'topic', name: 'Alpha plan', source_chat_id: 'src' }), chat({ id: 'src-b', kind: 'topic', name: 'Beta plan', source_chat_id: 'src' }),
    chat({ id: 'g', kind: 'group', name: 'Alpha group', last_message_at: '2026-06-02T00:00:00Z' }), chat({ id: 'g-a', kind: 'topic', name: 'Alpha notes', source_chat_id: 'g' })]

  it('keeps mobile multi-select in one column', async () => {
    vi.spyOn(shell, 'useMobileShell').mockReturnValue(true)
    await open({ onForward: vi.fn(async () => {}), chats: inGroup })
    await click($('[data-testid="forward-several"]'))
    expect($('[data-picker-source]')).toBeNull()
    expect($('[data-pick-row="g"]')).not.toBeNull()
  })

  it('does not pick a second copy of an empty DM after clearing the search', async () => {
    const contacts: ContactUser[] = [{ id: 'bot', type: 'agent', owner_user_id: 'me', display_name: 'North', avatar: null }]
    const chats = [chat({ id: 'src', kind: 'group' }), chat({ id: 'empty', peer_user_id: 'bot', peer_alias: 'North' })]
    await open({ chats, contacts, onForward: vi.fn(async () => {}) })
    await click($('[data-testid="forward-several"]'))
    await typeSearch('North')
    await click($('[data-pick-row="empty"]'))
    await typeSearch('')
    expect($('[data-pick-row="empty"]')?.getAttribute('aria-selected')).toBe('true')
    expect($('[data-pick-row="person:bot"]')).toBeNull()
    await click($('[data-pick-row="empty"]'))
    expect($('[data-pick-row="person:bot"]')?.getAttribute('aria-selected')).toBe('false')
  })

  it('only adds the sources to desktop multi-select and keeps checked topics across filters and searches', async () => {
    await open({ onForward: vi.fn(async () => {}), chats: inGroup })
    expect($('[data-picker-source]')).toBeNull()
    await click($('[data-testid="forward-several"]'))
    expect($('[role="radiogroup"] [role="separator"]')).toBeNull()
    await click($('[data-picker-source="topics"]'))
    expect(shown()).toEqual([['topics', 'src-a', 'src-b', 'g-a']])
    await click($('[data-pick-row="src-a"]'))
    await typeSearch('Alpha group')
    expect(shown()).toEqual([['topics', 'g-a']])
    expect($('[data-picker-source="topics"]')?.textContent).toContain('✓1')
    await click($('[data-picker-source="groups"]'))
    expect(shown()).toEqual([['groups', 'g']])
    await key('Enter')
    await click($('[data-testid="forward-message-dialog-action"]'))
    expect(sentTo().sort()).toEqual(['g', 'src-a'])
    await click($('[data-testid="forward-cancel"]'))
    await click($('[data-testid="forward-several"]'))
    expect($('[data-picker-source]')).toBeNull()
  })

  it('uses the member device and groups as search fields without adding recipients or duplicating a DM', async () => {
    const contacts: ContactUser[] = ['agent-a', 'agent-b'].map(id => ({
      // Their profiles are read (agent_public): an agent whose profile is not read yet is no one to pick (hasProfile).
      id, type: 'agent', display_name: id, avatar: null, owner_user_id: id === 'agent-a' ? 'me' : 'someone', device_id: 'desk', agent_public: false,
    }))
    heldRosters.set('src', ['agent-a', 'agent-b'])
    const chats = [chat({ id: 'src', kind: 'group', name: 'Launch' }),
      chat({ id: 'talk', peer_user_id: 'agent-a', peer_alias: 'Assistant', last_message_at: '2026-10-01T00:00:00Z' })]
    await open({ chats, contacts, onForward: vi.fn(async () => {}), desktopDevice: true })
    await click($('[data-testid="forward-several"]'))
    expect($('[data-picker-source="people"]')?.textContent).toContain('个人')
    expect($('[data-picker-source="agents"]')?.nextElementSibling?.getAttribute('role')).toBe('separator')
    expect($('[data-picker-source="device:local"]')?.textContent).toContain('Studio Mac（本机）')
    await typeSearch('Studio Mac')
    expect(shown()).toEqual([['chats', 'talk']])
    await click($('[data-pick-row="talk"]'))
    await click($('[data-picker-source^="device:"]'))
    await typeSearch('Launch')
    expect(document.querySelectorAll('[data-pick-row]')).toHaveLength(1)
    expect($('[data-pick-row="talk"]')?.getAttribute('aria-selected')).toBe('true')
    await typeSearch('')
    await click($('[data-picker-source="agents"]'))
    expect(shown()).toEqual([['agents', 'talk']])
    expect($('[data-pick-row="talk"]')?.textContent).toContain('Studio Mac')
    expect($('[data-pick-row="talk"]')?.textContent).toContain('Launch')
  })

  // From the merge review (Q871): the roster arrives while the sheet is open; the group hint follows it.
  it('Q871 late roster: uses the member device and groups as search fields without adding recipients or duplicating a DM', async () => {
    const contacts: ContactUser[] = ['agent-a', 'agent-b'].map(id => ({
      // Their profiles are read (agent_public): an agent whose profile is not read yet is no one to pick (hasProfile).
      id, type: 'agent', display_name: id, avatar: null, owner_user_id: id === 'agent-a' ? 'me' : 'someone', device_id: 'desk', agent_public: false,
    }))
    const chats = [chat({ id: 'src', kind: 'group', name: 'Launch' }),
      chat({ id: 'talk', peer_user_id: 'agent-a', peer_alias: 'Assistant', last_message_at: '2026-10-01T00:00:00Z' })]
    await open({ chats, contacts, onForward: vi.fn(async () => {}), desktopDevice: true })
    await click($('[data-testid="forward-several"]'))
    expect($('[data-picker-source="people"]')?.textContent).toContain('个人')
    expect($('[data-picker-source="agents"]')?.nextElementSibling?.getAttribute('role')).toBe('separator')
    expect($('[data-picker-source="device:local"]')?.textContent).toContain('Studio Mac（本机）')
    await typeSearch('Studio Mac')
    expect(shown()).toEqual([['chats', 'talk']])
    await click($('[data-pick-row="talk"]'))
    await click($('[data-picker-source^="device:"]'))
    heldRosters.set('src', ['agent-a', 'agent-b'])
    const { announceRosterCells } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    await act(async () => announceRosterCells('me', ['src']))
    await typeSearch('Launch')
    expect(document.querySelectorAll('[data-pick-row]')).toHaveLength(1)
    expect($('[data-pick-row="talk"]')?.getAttribute('aria-selected')).toBe('true')
    await typeSearch('')
    await click($('[data-picker-source="agents"]'))
    expect(shown()).toEqual([['agents', 'talk']])
    expect($('[data-pick-row="talk"]')?.textContent).toContain('Studio Mac')
    expect($('[data-pick-row="talk"]')?.textContent).toContain('Launch')
  })

  it('from a group: its topics first, under its name; from one of its topics: the others, and the group itself among the conversations', async () => {
    await open({ onForward: vi.fn(async () => {}), chats: inGroup })
    expect(shown()).toEqual([['here', 'src-a', 'src-b'], ['chats', 'g']])
    expect($('[data-pick-section="here"]')!.textContent).toContain('当前群「Team」的话题')
    await act(async () => { root.render(createElement(ForwardMessageDialog, { key: 'topic', messages: [message()], chats: inGroup, ownerId: 'me', sourceChatId: 'src-a', onForward: vi.fn(async () => {}), onClose: vi.fn() })) })
    expect(shown()).toEqual([['here', 'src-b'], ['chats', 'g', 'src']])
  })

  it('a search splits topics from conversations; the first match is Enter\'s, the arrows move it', async () => {
    await open({ onForward: vi.fn(async () => {}), chats: inGroup })
    await key('Enter')
    expect(sentTo(), 'nothing typed or moved to: Enter picks nothing').toEqual([])
    await typeSearch('alpha')
    expect(shown()).toEqual([['here', 'src-a'], ['chats', 'g'], ['topics', 'g-a']])
    expect($('[data-pick-row="g-a"]')!.textContent).toContain('Alpha group')
    await key('ArrowDown')
    expect($('[data-pick-row][data-selected]')!.getAttribute('data-pick-row')).toBe('g')
    await key('Enter')
    expect(sentTo()).toEqual(['g'])
  })

  it('rows stay where they were when it opened, whatever arrives meanwhile', async () => {
    const at = (id: string, time: string) => chat({ id, kind: 'group', name: id, last_message_at: time })
    const draw = (chats: ChatItem[]) => act(async () => { root.render(createElement(ForwardMessageDialog, { messages: [message()], chats, ownerId: 'me', sourceChatId: 'src', onForward: vi.fn(async () => {}), onClose: vi.fn() })) })
    await draw([at('a', '2026-06-03T00:00:00Z'), at('b', '2026-06-02T00:00:00Z')])
    await draw([at('a', '2026-06-03T00:00:00Z'), at('b', '2026-06-04T00:00:00Z'), at('c', '2026-06-05T00:00:00Z')])
    expect(shown()).toEqual([['chats', 'a', 'b', 'c']])
  })

  it('goes back to the pick on 取消, nothing picked, nothing sent', async () => {
    const onForward = vi.fn(async () => {})
    await open({ onForward })
    await click($('[data-pick-row="a"]'))
    await click($('[data-testid="forward-cancel"]'))
    expect($('[data-testid="forward-confirm"]')).toBeNull()
    expect($('[data-pick-row="a"]')!.getAttribute('aria-selected')).toBe('false')
    expect(onForward).not.toHaveBeenCalled()
  })

  it('ticks several once 多选 is on, then 下一步; the note offers no @ for several', async () => {
    const onForward = vi.fn(async () => {})
    await open({ onForward })
    await click($('[data-testid="forward-several"]'))
    await click($('[data-pick-row="a"]'))
    await click($('[data-pick-row="b"]'))
    expect($('[data-testid="forward-confirm"]')).toBeNull()
    await click($('[data-testid="forward-message-dialog-action"]'))
    expect(sentTo()).toEqual(['a', 'b'])
    expect(($('[data-testid="forward-note"]') as HTMLElement).dataset.mentionChat).toBe('')
    await click($('[data-testid="forward-send"]'))
    await flush()
    expect(onForward).toHaveBeenCalledWith(['a', 'b'], { text: '', toUserIds: [] }, expect.any(Function))
  })

  it('hands the typed note, and whom it @-s in the one chat picked, to the forward', async () => {
    const onForward = vi.fn(async () => {})
    await open({ onForward })
    await click($('[data-pick-row="a"]'))
    expect(($('[data-testid="forward-note"]') as HTMLElement).dataset.mentionChat).toBe('a')
    await typeNote('看一下这条')
    await click($('[data-testid="forward-send"]'))
    await flush()
    expect(onForward).toHaveBeenCalledWith(['a'], { text: '看一下这条', toUserIds: ['agent-1'] }, expect.any(Function))
  })

  it('after a failure part-way, stays on the send with only the chats still missing it', async () => {
    using warnings = vi.spyOn(console, 'warn')
    const onForward = vi.fn(async (_ids: string[], _note: unknown, sent: (chatId: string) => void): Promise<void> => { sent('a'); throw Object.assign(new Error('outbox refused'), { code: 'ECONNRESET' }) })
    const onClose = vi.fn()
    await open({ onForward, onClose })
    await click($('[data-testid="forward-several"]'))
    await click($('[data-pick-row="a"]'))
    await click($('[data-pick-row="b"]'))
    await click($('[data-testid="forward-message-dialog-action"]'))
    await click($('[data-testid="forward-send"]'))
    await flush()
    expect(onClose).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('转发失败')
    expect(document.body.textContent).not.toContain('outbox refused')
    expect(warnings).toHaveBeenCalledWith('[chat/forward] operation failed', { name: 'Error', code: 'ECONNRESET' })
    expect(sentTo()).toEqual(['b'])
    onForward.mockImplementation(async () => {})
    await click($('[data-testid="forward-send"]'))
    await flush()
    expect(onForward).toHaveBeenLastCalledWith(['b'], { text: '', toUserIds: [] }, expect.any(Function))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows the last supplied preview line and expands the complete supplied preview', async () => {
    const preview = 'First task update\nFinal task update'
    await open({ onForward: vi.fn(async () => {}), preview })
    await click($('[data-pick-row="a"]'))
    const summary = $('[data-testid="forward-preview"]')!
    expect(summary.querySelector('span')?.textContent).toBe('Final task update')
    expect(summary.textContent).not.toContain('First task update')
    await click($('[data-testid="forward-detail"]'))
    expect(summary.textContent).toBe(preview)
  })

  it('does not open the picker if an explicitly supplied preview is empty', async () => {
    await open({ onForward: vi.fn(async () => {}), preview: '' })
    expect($('[data-testid="forward-message-dialog"]')).toBeNull()
  })

  // @@@multi-select (#988) — several messages: one line says how many, 详情 shows each.
  it('says how many messages on one line, each of them under 详情', async () => {
    await open({ onForward: vi.fn(async () => {}), messages: [
      message({ id: 'm1', chat_id: 'src', content: 'first' }), message({ id: 'm2', chat_id: 'src', content: 'second' }),
      message({ id: 'm3', chat_id: 'src', content: 'third' }),
    ] })
    await click($('[data-pick-row="a"]'))
    const preview = () => $('[data-testid="forward-preview"]')!.textContent ?? ''
    expect(preview()).toContain('转发 3 条消息')
    expect(preview()).not.toContain('second')
    await click($('[data-testid="forward-detail"]'))
    expect(preview()).toContain('first')
    expect(preview()).toContain('second')
    expect(preview()).toContain('third')
  })
})

const groupTargets = () => [chat({ id: 'src' }), chat({ id: 'destination', kind: 'group', name: 'Destination' })]
const seat = (id: string) => ({ user_id: id, type: 'human', role: null, listen_mode: null })

it('rechecks a picked recipient after leaving the destination and forwards the note label as plain text', async () => {
  const onForward = vi.fn(async () => {})
  const toast = vi.fn()
  const read = Promise.withResolvers<{ chat_id: string; v: number; seats: ReturnType<typeof seat>[] }>()
  freshRoster.mockReturnValue(read.promise)
  await open({ onForward, toast, chats: groupTargets() })
  await click($('[data-pick-row="destination"]'))
  await typeNote('@[Reader](aid:agent-1) please read')
  await click($('[data-testid="forward-send"]'))
  expect(onForward).not.toHaveBeenCalled()
  expect(freshRoster).toHaveBeenCalledExactlyOnceWith('me', 'destination', true)
  await act(async () => { read.resolve({ chat_id: 'destination', v: 2, seats: [seat('me')] }) })
  await flush()
  expect(onForward).toHaveBeenCalledExactlyOnceWith(['destination'], { text: '@Reader please read', toUserIds: [] }, expect.any(Function))
  expect(toast).toHaveBeenCalledExactlyOnceWith(messagingZhCN.forward.mentionBecameText, 'warning')
})

it('keeps the intended active recipient and its mention in the forwarded note', async () => {
  const onForward = vi.fn(async () => {})
  freshRoster.mockResolvedValue({ chat_id: 'destination', v: 2, seats: [seat('me'), seat('agent-1')] })
  await open({ onForward, chats: groupTargets() })
  await click($('[data-pick-row="destination"]'))
  await typeNote('@[Reader](aid:agent-1) please read')
  await click($('[data-testid="forward-send"]'))
  await flush()
  expect(freshRoster).toHaveBeenCalledExactlyOnceWith('me', 'destination', true)
  expect(onForward).toHaveBeenCalledExactlyOnceWith(['destination'], { text: '@[Reader](aid:agent-1) please read', toUserIds: ['agent-1'] }, expect.any(Function))
})

it('keeps the note open when the roster cannot be verified', async () => {
  const onForward = vi.fn(async () => {})
  freshRoster.mockRejectedValue(new Error('fixture roster unavailable'))
  await open({ onForward, chats: groupTargets() })
  await click($('[data-pick-row="destination"]'))
  await typeNote('@[Reader](aid:agent-1) please read')
  await click($('[data-testid="forward-send"]'))
  await flush()
  expect(onForward).not.toHaveBeenCalled()
  expect($('[data-testid="forward-confirm"]')).not.toBeNull()
  expect($('[role="alert"]')).not.toBeNull()
})

it('does not add a roster request for an unaddressed room forward', async () => {
  const onForward = vi.fn(async () => {})
  await open({ onForward, chats: groupTargets() })
  await click($('[data-pick-row="destination"]'))
  await click($('[data-testid="forward-send"]'))
  await flush()
  expect(freshRoster).not.toHaveBeenCalled()
  expect(onForward).toHaveBeenCalledExactlyOnceWith(['destination'], { text: '', toUserIds: [] }, expect.any(Function))
})

it('does not add a roster request for a room forward that only mentions everyone', async () => {
  const onForward = vi.fn(async () => {})
  noteAudience.ids = ['*']
  await open({ onForward, chats: groupTargets() })
  await click($('[data-pick-row="destination"]'))
  await typeNote('@所有人 please read')
  await click($('[data-testid="forward-send"]'))
  await flush()
  expect(freshRoster).not.toHaveBeenCalled()
  expect(onForward).toHaveBeenCalledExactlyOnceWith(['destination'], { text: '@所有人 please read', toUserIds: ['*'] }, expect.any(Function))
})

it('does not enqueue a forward if confirmation is cancelled while the roster is being checked', async () => {
  const onForward = vi.fn(async () => {})
  const read = Promise.withResolvers<{ chat_id: string; v: number; seats: ReturnType<typeof seat>[] }>()
  freshRoster.mockReturnValue(read.promise)
  await open({ onForward, chats: groupTargets() })
  await click($('[data-pick-row="destination"]'))
  await typeNote('@[Reader](aid:agent-1) please read')
  await click($('[data-testid="forward-send"]'))
  expect(onForward).not.toHaveBeenCalled()
  await click($('[data-testid="forward-cancel"]'))
  expect($('[data-testid="forward-confirm"]')).toBeNull()
  await act(async () => { read.resolve({ chat_id: 'destination', v: 2, seats: [seat('me'), seat('agent-1')] }) })
  await flush()
  expect(onForward).not.toHaveBeenCalled()
})
