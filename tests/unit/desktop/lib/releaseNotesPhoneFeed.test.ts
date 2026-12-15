import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// iOS and Android shells run the same web build, so the feed is picked from the Capacitor platform at run time.
const shell = vi.hoisted(() => ({ os: 'web' }))
vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => false, getPlatform: () => shell.os } }
})

const ANDROID = 'https://site.test/help/release-notes/android/changelog.json'
const IOS = 'https://site.test/help/release-notes/ios/changelog.json'
const fetchFeed = vi.fn(async () => new Response(JSON.stringify([{ version: '0.3.23', url: 'https://site.test/x/#v0.3.23' }])))

beforeEach(() => {
  vi.stubGlobal('__GUGU_CHANGELOG_URLS__', { android: ANDROID, ios: IOS })
  vi.stubGlobal('fetch', fetchFeed)
  fetchFeed.mockClear()
})
afterEach(() => { vi.unstubAllGlobals() })

const { phoneChangelogUrl, releaseNotesFeed } = await import('@/lib/devices/releaseNotes')

it('the iOS shell reads the iOS feed', () => {
  expect(phoneChangelogUrl('ios')).toBe(IOS)
})

it('the Android shell and the web read the Android feed', () => {
  expect(phoneChangelogUrl('android')).toBe(ANDROID)
  expect(phoneChangelogUrl('web')).toBe(ANDROID)
})

it('a build without the feed addresses has none', () => {
  vi.stubGlobal('__GUGU_CHANGELOG_URLS__', undefined)
  expect(phoneChangelogUrl('ios')).toBe('')
})

it.each([
  ['ios', IOS],
  ['android', ANDROID],
])('the feed read on %s asks for its own feed', async (os, url) => {
  shell.os = os
  await releaseNotesFeed.reread()
  expect(fetchFeed).toHaveBeenCalledWith(url, { cache: 'no-cache' })
})
