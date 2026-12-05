import { describe, expect, it, vi } from 'vitest'

vi.mock('./ownSettings', () => ({ ownSettings: { reread: vi.fn() }, updateOwnSettingsKey: vi.fn() }))
const { parseGithubStarState, shouldOfferStar, STAR_REMIND_AFTER_MS } = await import('./githubStar')

const NOW = 1_800_000_000_000
const shown = (shows: number, ago: number, starred = false) => ({ shows, lastShownAt: NOW - ago, starred })

describe('shouldOfferStar', () => {
  it('shows when the tour is finished for the first time', () => {
    expect(shouldOfferStar(null, 'tourDone', NOW)).toBe(true)
  })

  it('shows only once on finishing the tour: a restarted tour finished again does not show it', () => {
    expect(shouldOfferStar(shown(1, 0), 'tourDone', NOW)).toBe(false)
  })

  it('never shows at launch before it was ever shown (skipped tour, or old accounts)', () => {
    expect(shouldOfferStar(null, 'launch', NOW)).toBe(false)
  })

  it('after Later or ✕, reminds once at the first launch 7 days later, not before', () => {
    expect(shouldOfferStar(shown(1, STAR_REMIND_AFTER_MS - 1), 'launch', NOW)).toBe(false)
    expect(shouldOfferStar(shown(1, STAR_REMIND_AFTER_MS), 'launch', NOW)).toBe(true)
  })

  it('at most twice', () => {
    expect(shouldOfferStar(shown(2, STAR_REMIND_AFTER_MS * 10), 'launch', NOW)).toBe(false)
    expect(shouldOfferStar(shown(2, STAR_REMIND_AFTER_MS * 10), 'tourDone', NOW)).toBe(false)
  })

  it('never again after Star', () => {
    expect(shouldOfferStar(shown(1, STAR_REMIND_AFTER_MS * 10, true), 'launch', NOW)).toBe(false)
    expect(shouldOfferStar(shown(1, 0, true), 'tourDone', NOW)).toBe(false)
  })
})

describe('parseGithubStarState', () => {
  it('reads absent as never shown and refuses a malformed value', () => {
    expect(parseGithubStarState({})).toBeNull()
    expect(parseGithubStarState({ githubStarPrompt: { shows: 1, lastShownAt: NOW, starred: false } })).toEqual({ shows: 1, lastShownAt: NOW, starred: false })
    expect(() => parseGithubStarState({ githubStarPrompt: { shows: '1' } })).toThrow()
  })
})
