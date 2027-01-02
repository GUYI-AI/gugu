import { afterEach, describe, expect, it, vi } from 'vitest'
import { OFFICIAL_SITE_ORIGIN, siteOrigin, sitePage } from '@gugu/core/shared/siteOrigin'
import { createContactQrPayload, createGroupInviteQrPayload, createGuguQrUrl, parseGuguQrPayload } from '@gugu/core/shared/qrPayload'
import { createReferralLinkForApp, parseReferralLink } from '@gugu/core/shared/referralLink'
import { oauthHandoffRedirect, oauthHandoffUrl, isOAuthAttemptRedirect } from '../../../apps/desktop/shared/oauth-attempt'
import { releaseNotesPageUrl } from '../../../apps/desktop/electron/updateFeeds'
import { siteOriginSetting } from '../../../scripts/build/site-origin.mts'
import { loginErrorParts } from '../../../apps/desktop/src/pages/login/loginErrorLinks'

// The build replaces __GUGU_BACKEND__ (vite.config.mts); here the identifier reads the global, so a stub is a build.
const build = (origin: string | undefined) => {
  if (origin === undefined) vi.unstubAllGlobals()
  else vi.stubGlobal('__GUGU_BACKEND__', origin ? { site: origin } : {})
}
// A group join token is 32 hex digits; any value of that shape will do.
const JOIN = 'a'.repeat(32)
const ATTEMPT = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
afterEach(() => vi.unstubAllGlobals())

describe('one site origin for every site link', () => {
  it('is the official site when the build sets none', () => {
    build(undefined)
    expect(siteOrigin()).toBe(OFFICIAL_SITE_ORIGIN)
    expect(createGuguQrUrl(createContactQrPayload(42))).toBe(`${OFFICIAL_SITE_ORIGIN}/j/?42`)
    expect(oauthHandoffUrl()).toBe(`${OFFICIAL_SITE_ORIGIN}/zh/auth/callback/`)
    expect(releaseNotesPageUrl('linux')).toBe(`${OFFICIAL_SITE_ORIGIN}/help/release-notes/linux/`)
  })

  it('moves every link to the site the build names', async () => {
    build('https://chat.example.org')
    expect(sitePage('zh/terms.html')).toBe('https://chat.example.org/zh/terms.html')
    const invite = createGuguQrUrl(createGroupInviteQrPayload(7, JOIN))
    expect(invite.startsWith('https://chat.example.org/j/?7.')).toBe(true)
    expect(parseGuguQrPayload(invite)).toEqual(createGroupInviteQrPayload(7, JOIN))
    const referral = await createReferralLinkForApp('ABCDEF123456')
    expect(referral).toBe('https://chat.example.org/j/?r=ABCDEF123456')
    expect(parseReferralLink(referral)).toBe('ABCDEF123456')
    expect(parseReferralLink(`${OFFICIAL_SITE_ORIGIN}/j/?r=ABCDEF123456`)).toBeNull()
    const native = `gugu://auth/callback?gugu_oauth_attempt=${ATTEMPT}`
    const handoff = oauthHandoffRedirect(native)
    expect(handoff).toBe(`https://chat.example.org/zh/auth/callback/?scheme=gugu&gugu_oauth_attempt=${ATTEMPT}`)
    expect(isOAuthAttemptRedirect(handoff, 'gugu://auth/callback')).toBe(true)
    expect(releaseNotesPageUrl('darwin')).toBe('https://chat.example.org/help/release-notes/macos/')
  })

  it('hands a sign-in back to the scheme of this build\'s tier, and to no other tier\'s', () => {
    build(undefined)
    vi.stubGlobal('__GUGU_TIER__', 'acceptance-local')
    const own = `gugu-acceptance-local://auth/callback?gugu_oauth_attempt=${ATTEMPT}`
    expect(isOAuthAttemptRedirect(oauthHandoffRedirect(own), 'gugu-acceptance-local://auth/callback')).toBe(true)
    expect(() => oauthHandoffRedirect(`gugu-acceptance-other://auth/callback?gugu_oauth_attempt=${ATTEMPT}`)).toThrow()
  })

  it('has no site, and no link to the official one, when the build sets it empty', async () => {
    build('')
    expect(siteOrigin()).toBeNull()
    expect(sitePage('zh/privacy.html')).toBeNull()
    // QR and share links keep working in the App: its own scheme, read by the scanner and by paste.
    const contact = createGuguQrUrl(createContactQrPayload(42))
    expect(contact).toBe('gugu://open/j/?42')
    expect(parseGuguQrPayload(contact)).toEqual(createContactQrPayload(42))
    const invite = createGuguQrUrl(createGroupInviteQrPayload(7, JOIN))
    expect(invite.startsWith('gugu://open/j/?7.')).toBe(true)
    expect(parseGuguQrPayload(invite)).toEqual(createGroupInviteQrPayload(7, JOIN))
    await expect(createReferralLinkForApp('ABCDEF123456')).rejects.toThrow('no website')
    expect(parseReferralLink(`${OFFICIAL_SITE_ORIGIN}/j/?r=ABCDEF123456`)).toBeNull()
    expect(oauthHandoffUrl()).toBeNull()
    expect(() => oauthHandoffRedirect(`gugu://auth/callback?gugu_oauth_attempt=${ATTEMPT}`)).toThrow()
    expect(isOAuthAttemptRedirect(`${OFFICIAL_SITE_ORIGIN}/zh/auth/callback/?scheme=gugu&gugu_oauth_attempt=${ATTEMPT}`, 'gugu://auth/callback')).toBe(false)
    expect(releaseNotesPageUrl('linux')).toBeNull()
  })
})

describe('login error links follow the site', () => {
  const links = (message: string) => loginErrorParts(message).filter(part => part.href).map(part => part.href)
  const official = `See ${OFFICIAL_SITE_ORIGIN}/help/ or gugu.nextmind.space/hk to recover.`
  it('links the official site and its bare recovery address by default', () => {
    build(undefined)
    expect(links(official)).toEqual([`${OFFICIAL_SITE_ORIGIN}/help/`, `${OFFICIAL_SITE_ORIGIN}/hk`])
  })
  it('links only the build\'s own site, and no bare official address', () => {
    build('https://chat.example.org')
    expect(links(official)).toEqual([])
    expect(links('See https://chat.example.org/help/ please')).toEqual(['https://chat.example.org/help/'])
  })
  it('links nothing without a site', () => {
    build('')
    expect(links(official)).toEqual([])
  })
})

describe('GUGU_SITE_ORIGIN at build time', () => {
  it('takes an https origin or empty, and stops the build on anything else', () => {
    expect(siteOriginSetting('')).toBe('')
    expect(siteOriginSetting('  ')).toBe('')
    expect(siteOriginSetting('https://chat.example.org')).toBe('https://chat.example.org')
    expect(siteOriginSetting('https://chat.example.org/')).toBe('https://chat.example.org')
    for (const bad of ['chat.example.org', 'http://chat.example.org', 'https://chat.example.org/gugu', 'https://u:p@chat.example.org', 'https://chat.example.org/?x=1']) {
      expect(() => siteOriginSetting(bad), bad).toThrow('GUGU_SITE_ORIGIN')
    }
  })
})
