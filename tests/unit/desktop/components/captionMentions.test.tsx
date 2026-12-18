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
