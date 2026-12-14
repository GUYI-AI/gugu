// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { UI_EVENTS } from '@/lib/uiEvents'
import { ReleaseNotesOpener } from '@/components/ReleaseNotesOpener'

const host = vi.hoisted(() => ({
  capabilities: { appVersion: true },
  getAppVersion: async () => '0.3.23',
  fetchChangelog: undefined as (() => Promise<unknown>) | undefined,
}))
vi.mock('@/platform', () => ({ platform: host }))
vi.mock('@/lib/messages/groupDetailsEntryHint', () => ({ initializeGroupDetailsEntryHint: () => {} }))

const marker = 'gugu:releaseNotes:lastSeenVersion'
const androidFeed = 'https://example.test/help/release-notes/android/changelog.json'
const androidPage = 'https://example.test/help/release-notes/android/#v0-3-23'
const desktopPage = 'https://example.test/help/release-notes/macos/#v0-3-23'
const entries = (url: string) => [{ version: '0.3.23', url }]

describe('platform-owned release notes', () => {
  let harness: ReturnType<typeof createReactHarness>
  const fetchFeed = vi.fn(async () => Response.json(entries(androidPage)))
  const open = vi.fn()

  beforeEach(() => {
    harness = createReactHarness()
    host.fetchChangelog = undefined
    fetchFeed.mockClear()
    open.mockClear()
    vi.stubGlobal('__GUGU_CHANGELOG_URL__', androidFeed)
    vi.stubGlobal('__GUGU_ANDROID_CHANGELOG_URL__', androidFeed)
    vi.stubGlobal('fetch', fetchFeed)
    vi.spyOn(window, 'open').mockImplementation(open)
    localStorage.setItem(marker, '0.3.22')
  })

  afterEach(() => {
    harness.cleanup()
    vi.unstubAllGlobals()
    localStorage.removeItem(marker)
  })

  it('does not ask for Android notes, open them, or record the iOS upgrade as seen', async () => {
    const { iosPlatform } = await import('@/platform/ios')
    host.fetchChangelog = iosPlatform.fetchChangelog
    await harness.render(createElement(ReleaseNotesOpener))
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openReleaseNotes)) })
    expect(open).not.toHaveBeenCalled()
    expect(localStorage.getItem(marker)).toBe('0.3.22')
    expect(fetchFeed).not.toHaveBeenCalled()
  })

  it('fetches the Android feed and opens its exact entry once after an upgrade', async () => {
    const { capacitorPlatform } = await import('@/platform/capacitor')
    host.fetchChangelog = capacitorPlatform.fetchChangelog
    await harness.render(createElement(ReleaseNotesOpener))
    await harness.render(createElement(ReleaseNotesOpener))

    expect(fetchFeed).toHaveBeenCalledExactlyOnceWith(androidFeed, { cache: 'no-cache' })
    expect(open).toHaveBeenCalledExactlyOnceWith(androidPage, '_blank', 'noopener')
    expect(localStorage.getItem(marker)).toBe('0.3.23')

    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openReleaseNotes)) })
    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenLastCalledWith(androidPage, '_blank', 'noopener')
  })

  it.each([
    { case: 'first installation', seen: null, feed: entries(androidPage), expected: '0.3.23' },
    { case: 'release not published yet', seen: '0.3.22', feed: [{ version: '0.3.22', url: androidPage }], expected: '0.3.22' },
  ])('does not auto-open on Android: $case', async ({ seen, feed, expected }) => {
    const { capacitorPlatform } = await import('@/platform/capacitor')
    host.fetchChangelog = capacitorPlatform.fetchChangelog
    if (seen === null) localStorage.removeItem(marker)
    fetchFeed.mockResolvedValueOnce(Response.json(feed))

    await harness.render(createElement(ReleaseNotesOpener))

    expect(fetchFeed).toHaveBeenCalledExactlyOnceWith(androidFeed, { cache: 'no-cache' })
    expect(open).not.toHaveBeenCalled()
    expect(localStorage.getItem(marker)).toBe(expected)
  })

  it('opens the exact desktop entry through the host fetch, not the Android URL', async () => {
    const fetchFromHost = vi.fn(async () => entries(desktopPage))
    host.fetchChangelog = fetchFromHost

    await harness.render(createElement(ReleaseNotesOpener))
    expect(fetchFromHost).toHaveBeenCalledTimes(1)
    expect(fetchFeed).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledExactlyOnceWith(desktopPage, '_blank', 'noopener')
    expect(localStorage.getItem(marker)).toBe('0.3.23')
  })
})
