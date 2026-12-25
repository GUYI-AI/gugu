// @vitest-environment jsdom
// China edition: what someone this person blocked wrote reaches them nowhere the client draws it, and the server's
// content refusals are recognised in each shape they arrive in.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import type { MessageArrival } from '@gugu/core/shared/ui/notificationModels'

const { hidden, showNotification } = vi.hoisted(() => ({
  hidden: new Set(['ann']),
  showNotification: vi.fn<(payload: unknown) => Promise<void>>().mockResolvedValue(undefined),
}))
vi.mock('@gugu/core/shared/region', async original => ({ ...await original<object>(), CN_BUILD: true }))
vi.mock('../../../apps/desktop/src/platform', () => ({ platform: { capabilities: { notifications: true }, showNotification } }))
vi.mock('../../../apps/desktop/src/lib/hiddenSenders', () => ({ hiddenSenders: () => hidden, provideHiddenSenders: () => undefined }))

const { hideBlocked } = await import('../../../apps/desktop/src/lib/safety')
const { moderationRefusal } = await import('../../../apps/desktop/src/lib/moderationRefusal')
const { callsMe } = await import('../../../apps/desktop/src/lib/messages/liveCalls')
const { readHeadEvent, readUserEvent } = await import('../../../apps/desktop/src/lib/sync/listEvents')
const { createAlertClaims, notify } = await import('../../../apps/desktop/src/lib/sync/alerts')
const { messageActionItems } = await import('../../../apps/desktop/src/components/chat/messageActionItems')

const said = (over: Partial<MessageItem> = {}) => ({ id: 'm1', chat_id: 'g', sender_user_id: 'ann', content: 'buy now', content_type: 'text',
  created_at: '2026-01-01T00:00:00.000Z', retracted_at: null, to_user_ids: ['me'], is_whisper: false, is_mine: false, seq: 3,
  reply_to_message_id: null, reply_to_sender_user_id: null, reply_to_content: null, ...over }) as MessageItem

beforeEach(() => { showNotification.mockClear() })

describe("a blocked sender's message", () => {
  it('keeps none of its words, files or addressees', () => {
    const [shown] = hideBlocked([said({ content_type: 'attachment', content: '{"fileName":"a.png"}', file_blob_id: 'b' })], hidden)
    expect(shown).toMatchObject({ blocked: true, content: '', content_type: 'text', file_blob_id: null, to_user_ids: null, retracted_at: expect.any(String) })
  })
  it("keeps a whisper's recipient, and hides the quote in a reply to them", () => {
    expect(hideBlocked([said({ is_whisper: true })], hidden)[0]!.to_user_ids).toEqual(['me'])
    const reply = said({ sender_user_id: 'bo', content: 'no ads', reply_to_sender_user_id: 'ann', reply_to_content: 'buy now' })
    expect(hideBlocked([reply], hidden)[0]).toMatchObject({ content: 'no ads', reply_blocked: true, reply_to_content: null })
  })
  it("leaves system lines and everybody else's rows as they are", () => {
    const rows = [said({ content_type: 'system' }), said({ sender_user_id: 'bo' })]
    expect(hideBlocked(rows, hidden)).toBe(rows)
  })
  it('offers no reply, copy, forward, favorite or quote', () => {
    const [shown] = hideBlocked([said()], hidden)
    const t = ((key: string) => key) as never
    const items = messageActionItems({ about: 'message', content: shown!.content, isRetracted: !!shown!.retracted_at, starred: false,
      onReply: vi.fn(), onCopy: vi.fn(), onQuoteToComposer: vi.fn(), onForward: vi.fn(), onStar: vi.fn() }, t)
    expect(items.map(item => [item.key, item.disabled])).toEqual([['reply', true], ['copy', true], ['quoteToComposer', true], ['forward', true], ['star', true]])
  })
})

describe('a blocked sender calling me', () => {
  it('is not a stop of the live pill, by name or @all', () => {
    for (const to of [['me'], ['*']]) {
      expect(callsMe(said({ to_user_ids: to }), 'me')).toBe(false)
      expect(callsMe(said({ to_user_ids: to, sender_user_id: 'bo' }), 'me')).toBe(true)
    }
  })
  it("is not a call of the list, on the group's channel or my own", () => {
    const preview = (sender: string) => ({ id: 'm1', seq: 3, created_at: '2026-01-01T00:00:00.000Z', sender_user_id: sender, preview: 'hi', content_type: 'text' })
    const head = (sender: string) => readHeadEvent('g', 'head', { chat_id: 'g', head_seq: 1, message_id: 'm1', seq: 3, sender_user_id: sender, calls: ['*'], preview: preview(sender) }, 'me')
    const call = (sender: string) => readUserEvent('call', { chat_id: 'd', reason: 'peer', row: { id: 'm1', seq: 3, is_whisper: false }, preview: preview(sender) }, 'me')
    const callOf = (event: ReturnType<typeof head>) => event.changes.flatMap(change => change.kind === 'message' ? [change.message.call] : [])
    expect([callOf(head('ann')), callOf(head('bo'))]).toEqual([[null], ['explicit']])
    expect([callOf(call('ann')), callOf(call('bo'))]).toEqual([[null], ['peer']])
  })
  it('shows no system notification', async () => {
    const chat = { id: 'g', kind: 'group', name: 'Team', is_muted: false, last_read_seq: 0 } as ChatItem
    const arrival = (sender: string): MessageArrival => ({ id: sender, chat_id: 'g', seq: 3, sender_user_id: sender, created_at: 'x', content_type: 'text',
      client_message_id: null, preview: 'hi', send_group_id: null, send_group_size: null, calls: true })
    const at = { accountId: 'me', settings: { chatMessages: true, chatSound: true }, peerName: null, onScreen: () => false, isCurrent: () => true, claim: createAlertClaims() }
    await notify(arrival('ann'), chat, at)
    expect(showNotification).not.toHaveBeenCalled()
    await notify(arrival('bo'), chat, at)
    expect(showNotification).toHaveBeenCalledTimes(1)
  })
})

describe('a content refusal', () => {
  it("is read from the database's hint, wrapped or not, and from the attachments function's code", () => {
    const database = { message: 'content_rejected', code: '42501', hint: 'content_rejected' }
    expect(moderationRefusal(database)).toBe('content_rejected')
    expect(moderationRefusal(new Error(database.message, { cause: database }))).toBe('content_rejected')
    expect(moderationRefusal(new AttachmentsError('commit', 403, 'account_restricted', 'account_restricted'))).toBe('account_restricted')
    expect(moderationRefusal(new AttachmentsError('commit', 403, 'forbidden', 'forbidden'))).toBeNull()
  })
})
