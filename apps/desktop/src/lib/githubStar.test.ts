import { describe, expect, it, vi } from 'vitest'

vi.mock('./ownSettings', () => ({ ownSettings: { reread: vi.fn() }, updateOwnSettingsKey: vi.fn() }))
const { parseGithubStarState, shouldOfferStar } = await import('./githubStar')

const NOW = 1_800_000_000_000

describe('shouldOfferStar', () => {
  it('shows when the tour is finished for the first time', () => {
    expect(shouldOfferStar(null)).toBe(true)
  })

  it('shows once per account: a restarted tour finished again does not show it', () => {
    expect(shouldOfferStar({ shownAt: NOW })).toBe(false)
  })
})

describe('parseGithubStarState', () => {
  it('reads absent as never shown and refuses a malformed value', () => {
    expect(parseGithubStarState({})).toBeNull()
    expect(parseGithubStarState({ githubStarPrompt: { shownAt: NOW } })).toEqual({ shownAt: NOW })
    expect(() => parseGithubStarState({ githubStarPrompt: { shownAt: '1' } })).toThrow()
  })
})
