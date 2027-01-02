import { OFFICIAL_SITE_ORIGIN, type BackendRecord } from '../../packages/core/src/cloud/backend.ts'
import { hasOfficialServerPackages, serverChannelForDb } from './build-env-preflight.mts'
import { siteOriginSetting } from './site-origin.mts'

export const OFFICIAL_SERVER_DOWNLOAD_BASE = 'https://download.gugu.nextmind.space/releases/server'

/** The global app is a second official product: nothing may reach it from the official defaults by omission. */
const GLOBAL_DECLARES = ['GUGU_SITE_ORIGIN', 'GUGU_SERVER_DOWNLOAD_BASE', 'GUGU_RELAY_URL', 'GUGU_GOOGLE_SIGN_IN']

/** A global build states every address, and its server packages are on the channel its service names are. */
function checkGlobalBuild(env: Record<string, string | undefined>, channel: 'stable' | 'beta'): void {
  if (env.GUGU_TIER !== 'global') return
  const unsaid = GLOBAL_DECLARES.filter(name => env[name] === undefined)
  if (unsaid.length) throw new Error(`A global build states every address (empty: none). Missing: ${unsaid.join(', ')}`)
  // The global app names its server as stable (server-names.ts), so its packages and downloads must be stable too.
  if (channel !== 'stable') throw new Error('A global build is on the stable server channel: set GUGU_PRODUCTION_DB_HOST to the host of its backend')
}

/** The backend record a build is made with. */
export function backendRecord(env: Record<string, string | undefined>, url: string, anonKey: string): BackendRecord {
  const channel = serverChannelForDb(env.VITE_SUPABASE_URL || url || null)
  checkGlobalBuild(env, channel)
  // Unset is the official default (on); a build that states it empty or "0" has no Google sign-in.
  const google = env.GUGU_GOOGLE_SIGN_IN ?? '1'
  const site = env.GUGU_SITE_ORIGIN === undefined ? OFFICIAL_SITE_ORIGIN : siteOriginSetting(env.GUGU_SITE_ORIGIN)
  const serverDownload = env.GUGU_SERVER_DOWNLOAD_BASE || (hasOfficialServerPackages(url) ? OFFICIAL_SERVER_DOWNLOAD_BASE : '')
  return {
    ...(url ? { url } : {}),
    ...(anonKey ? { anonKey } : {}),
    ...(site ? { site } : {}),
    ...(env.GUGU_RELAY_URL ? { relay: env.GUGU_RELAY_URL } : {}),
    ...(google === '' || google === '0' ? {} : { google: true as const }),
    ...(serverDownload ? { serverDownload } : {}),
    ...(env.GUGU_CLOUD_COMPUTER_URL ? { cloudComputer: env.GUGU_CLOUD_COMPUTER_URL } : {}),
    ...(env.GUGU_ERROR_REPORTING_ENDPOINT ? { errorReporting: env.GUGU_ERROR_REPORTING_ENDPOINT } : {}),
    ...(env.GUGU_PRODUCT_EVENTS_HOST && env.GUGU_PRODUCT_EVENTS_KEY
      ? { productEvents: { host: env.GUGU_PRODUCT_EVENTS_HOST, key: env.GUGU_PRODUCT_EVENTS_KEY } } : {}),
    ...(channel === 'stable' ? { siteSharesLogin: true as const } : {}),
  }
}
