import { localizedManifestText } from '../../session/shared/extensions/catalog'
import { WORKSPACE_APP_ID } from '../../session/shared/extensions/app-runtime-protocol'
import { appsHere } from './appsHere'

export interface MarketApp { id: string; name: string; iconUrl: string | null }

/**
 * The Apps the market offers, by name in `locale`, without the one gugu ships: what a list that picks among Apps shows.
 * Null where this device has no Apps (the web).
 */
export async function listMarketApps(locale: string): Promise<MarketApp[] | null> {
  if (!appsHere) return null
  const answer = await appsHere.catalog()
  if (!answer.success || !answer.data) throw new Error(answer.error || 'The App market is unreadable')
  return answer.data
    .filter(({ manifest }) => manifest.id !== WORKSPACE_APP_ID)
    .map(({ manifest, iconUrl }) => ({ id: manifest.id, name: localizedManifestText(manifest, locale).name, iconUrl }))
    .sort((a, b) => a.name.localeCompare(b.name, locale))
}

/** The account's answer about its Apps was just changed from here: this device asks again now (the others within minutes). */
export async function refreshAppPolicy(): Promise<void> {
  await appsHere?.refreshPolicy()
}
