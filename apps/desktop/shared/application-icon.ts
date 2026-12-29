import { ownServer } from '@gugu/core/cloud/ownServer'
import catalog from './application-icons.json'

export interface ApplicationIconCatalog {
  icons: readonly { id: string }[]
  servers: Readonly<Record<string, string>>
}

// @@@application-icon-origin - probeServer stores a canonical origin. An account name, team
// preference, server answer, or a link being previewed must never select an OS icon.
export function applicationIconId(url: string | undefined, { icons, servers }: ApplicationIconCatalog): string {
  if (!url || !url.startsWith('https://') || !Object.prototype.hasOwnProperty.call(servers, url)) return 'default'
  const id = servers[url]
  return id && icons.some(icon => icon.id === id) ? id : 'default'
}

// A successful server change relaunches the desktop or reloads the mobile page.
// Resolve afresh on startup, including when an update removes an old mapping.
export function currentApplicationIcon(): string {
  return applicationIconId(ownServer()?.url, catalog)
}
