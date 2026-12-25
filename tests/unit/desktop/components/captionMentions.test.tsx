// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { MessageBubble } from '@/components/chat/MessageBubble'
import { MessageAlbumContext } from '@/components/chat/MessageAlbumContext'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  harness = createReactHarness()
})
afterEach(() => {
  harness.cleanup()
  vi.unstubAllGlobals()
})

const bob: MemberProfileCardModel = { id: 'bob', displayName: 'Bob', avatar: null, email: null, type: 'human', role: 'member' }
const file = (id: string, caption: string | undefined, extra: Partial<MessageItem> = {}) => message({
  id, chat_id: 'group', sender_user_id: 'alice', is_mine: false, content_type: 'attachment', file_blob_id: `blob-${id}`,
  content: attachmentEnvelope(`${id}.pdf`, 1234, 'application/pdf', caption), ...extra,
})

async function draw(msg: MessageItem, album?: MessageItem[]) {
  await renderWithAppProviders(harness, <MessageAlbumContext.Provider value={new Map(album ? [[msg.id, album]] : [])}>
    <MessageBubble msg={msg} isGroup memberProfiles={{ bob }} compactMobile={false} onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  </MessageAlbumContext.Provider>)
  return [...harness.container.querySelectorAll<HTMLElement>('[data-mention]')].map(node => node.textContent)
}

describe('mentions in a file caption', () => {
  it('draws an @ of an addressed member as a mention, as in a text message', async () => {
    expect(await draw(file('one', 'see this @Bob', { to_user_ids: ['bob'] }))).toEqual(['@Bob'])
  })

  it('leaves an @ of a non-member or a literal @ as plain text', async () => {
    expect(await draw(file('one', 'mail me at x@y.z or @Carol', { to_user_ids: [] }))).toEqual([])
    harness.cleanup(); harness = createReactHarness()
    expect(await draw(file('two', 'ping @Bob', { to_user_ids: [] })), 'a name nobody was addressed by stays plain').toEqual([])
  })

  it('draws the album caption the same way, from the row that carries it', async () => {
    const first = file('first', undefined), last = file('last', 'both @Bob', { to_user_ids: ['bob'] })
    expect(await draw(first, [first, last])).toEqual(['@Bob'])
    harness.cleanup(); harness = createReactHarness()
    const plainLast = file('last', 'both @Carol', { to_user_ids: [] })
    expect(await draw(first, [first, plainLast])).toEqual([])
  })

  it('keeps a whisper caption unhighlighted', async () => {
    expect(await draw(file('one', 'just you @Bob', { to_user_ids: ['bob'], is_whisper: true }))).toEqual([])
  })
})

describe('a group mention of the signed-in reader', () => {
  const lin = { ...bob, id: 'lin', displayName: 'Lin' }
  const profiles = { bob, lin }
  const self = () => [...harness.container.querySelectorAll('[data-mention="self"]')].map(node => node.textContent)
  const badge = () => harness.container.querySelector('[data-message-targeting]')
  async function show(row: MessageItem, viewer = 'lin', isGroup = true) {
    await renderWithAppProviders(harness,
      <MessageBubble msg={row} isGroup={isGroup} memberProfiles={profiles} compactMobile={false}
        onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />,
      { auth: { id: viewer } })
  }

  it('marks only the current reader, even on the same cached row after an account switch', async () => {
    const row = message({ content: '@Lin and @Bob', to_user_ids: ['lin', 'bob'] })
    await show(row)
    expect(self()).toEqual(['@Lin'])
    expect(harness.container.querySelector('[data-mention="true"]')?.textContent).toBe('@Bob')
    expect(badge()).toBeNull()
    await show(row, 'bob')
    expect(self()).toEqual(['@Bob'])
    expect(badge()).toBeNull()
    await show(row, 'unaddressed')
    expect(self()).toEqual([])
  })

  it('marks the caption without adding a targeting badge', async () => {
    await show(file('direct', 'see this @Lin', { to_user_ids: ['lin'] }))
    expect(self()).toEqual(['@Lin'])
    expect(badge()).toBeNull()
  })

  it.each([true, false])('marks only the new reply after a quote (source link: %s)', async linked => {
    const source = linked ? { reply_to_message_id: 'source', reply_to_content: '@Lin previous words', reply_to_sender_user_id: 'bob' } : {}
    await show(message({ ...source, content: '> [Bob]: @Lin previous\n\n@Lin look', to_user_ids: ['lin'] }))
    expect(self()).toEqual(['@Lin'])
    expect(harness.container.textContent).toContain('@Lin previous')
    expect(harness.container.textContent).not.toContain('#ggm-')
    expect(badge()).toBeNull()
    await show(message({ ...source, content: '> [Bob]: @Lin previous\n\nOK', to_user_ids: ['lin'] }))
    expect(self()).toEqual([])
    expect(badge()?.textContent).toContain('Lin')
  })

  it('keeps a plain quoted reply literal for its recipient and bystanders', async () => {
    const reply = '@Lin **literal** @Lin and `@Lin`'
    const row = message({ content: '> [Bob]: old\n\n' + reply, to_user_ids: ['lin'] })
    await show(row)
    expect(self()).toEqual(['@Lin', '@Lin'])
    expect(harness.container.textContent).toContain(reply)
    await show(row, 'bob')
    expect(self()).toEqual([])
    expect(harness.container.textContent).toContain(reply)
  })

  it('keeps the fallback badge when the only occurrence is in code', async () => {
    await show(message({ content: '`@Lin`', to_user_ids: ['lin'] }))
    expect(self()).toEqual([])
    expect(badge()?.textContent).toContain('Lin')
  })

  it.each([
    ['unaddressed text', { content: '@Lin', to_user_ids: ['bob'] }],
    ['broadcast', { content: '@Lin', to_user_ids: ['*'] }],
    ['outgoing', { content: '@Lin', to_user_ids: ['lin'], is_mine: true }],
    ['whisper', { content: '@Lin', to_user_ids: ['lin'], is_whisper: true }],
    ['stale marker', { content: '[@Lin](#ggm-old-self)', to_user_ids: ['lin'] }],
    ['reply alone', { content: 'OK', to_user_ids: ['lin'], reply_to_sender_user_id: 'lin' }],
  ] as const)('does not mark %s', async (_label, fields) => {
    await show(message({ ...fields, to_user_ids: [...fields.to_user_ids] }))
    expect(self()).toEqual([])
  })

  it('does not mark names in a DM', async () => {
    await show(message({ content: '@Lin', to_user_ids: ['lin'] }), 'lin', false)
    expect(self()).toEqual([])
  })
})
