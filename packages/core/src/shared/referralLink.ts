import { siteOrigin, sitePage } from './siteOrigin'

/** A referral is distinct from a contact number and a group join token. */
export function normalizeReferralCode(value: string): string | null {
  const code = value.trim().toUpperCase()
  return /^[A-F0-9]{12}$/.test(code) ? code : null
}

/** Referrals are part of billing, an official service: the link lives on the official site and a build without a site has none. */
function createReferralLink(value: string, channel: 'stable' | 'beta' = 'stable'): string {
  const code = normalizeReferralCode(value)
  if (!code) throw new Error('Invalid personal referral code')
  const page = sitePage('j/')
  if (!page) throw new Error('This build has no website for referral links')
  return `${page}?r=${code}${channel === 'beta' ? '&channel=beta' : ''}`
}

/** Use the running host's scheme: a built renderer can still be launched from source. */
export async function createReferralLinkForApp(value: string, readAppCallback?: () => Promise<string>): Promise<string> {
  const callback = await readAppCallback?.()
  return createReferralLink(value, callback && new URL(callback).protocol === 'gugu-beta:' ? 'beta' : 'stable')
}

export function parseReferralLink(value: string): string | null {
  try {
    const url = new URL(value)
    const site = siteOrigin()
    if (!site || !(url.protocol === 'https:' || /^gugu(?:-cn)?(?:-beta|-dev)?:$/.test(url.protocol)) || url.hostname !== new URL(site).hostname
      || !/^\/j\/?$/.test(url.pathname) || [...url.searchParams.keys()].some(key => key !== 'r' && key !== 'channel')
      || url.searchParams.getAll('r').length !== 1) return null
    return normalizeReferralCode(url.searchParams.get('r') ?? '')
  } catch { return null }
}
