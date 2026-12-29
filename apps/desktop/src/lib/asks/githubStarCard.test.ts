// @vitest-environment jsdom
/** The card against the real deck and bell: two accounts, one computer. */
import { expect, it, vi } from 'vitest'

vi.mock('@renderer/lib/open-web-link', () => ({ openExternalLinkInBrowser: vi.fn() }))

const { persistentNotices } = await import('../notices')
const { showGithubStarCard } = await import('./githubStarCard')

it('what one account did with its card says nothing about another account\'s', () => {
  showGithubStarCard('account-a', () => {})
  persistentNotices.defer(persistentNotices.read().at(-1)!.key)
  showGithubStarCard('account-b', () => {})
  expect(persistentNotices.read().at(-1)).toMatchObject({ deferred: false })
})
