// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'

/** A link on an agent's session page names that page (`SessionClickPlace`): no private chat is looked up for it. */
const nav = vi.hoisted(() => ({ followLink: vi.fn(() => true), openLinkTarget: vi.fn(async () => undefined) }))
vi.mock('@/lib/guguLinks', async original => ({ ...await original<typeof import('../../../../apps/desktop/src/lib/guguLinks')>(), followLink: nav.followLink, openLinkTarget: nav.openLinkTarget }))
const { followConversationLink } = await import('@/lib/followConversationLink')

const FILE = 'gugu-file://f1111111-2222-4333-8444-555555555552'
beforeEach(() => { nav.followLink.mockClear(); nav.openLinkTarget.mockClear() })

it('asks a folder file on the session page it was clicked on', () => {
  const page = { kind: 'session' as const, projectId: 'project', sessionId: 'session' }
  expect(followConversationLink(FILE, page)).toBe(true)
  expect(nav.openLinkTarget).toHaveBeenCalledWith(expect.objectContaining({ kind: 'file', itemId: 'f1111111-2222-4333-8444-555555555552' }), { from: page })
  expect(nav.followLink).not.toHaveBeenCalled()
})

it('follows a link with no page as before', () => {
  expect(followConversationLink(FILE)).toBe(true)
  expect(nav.followLink).toHaveBeenCalledWith(FILE)
  expect(nav.openLinkTarget).not.toHaveBeenCalled()
})
