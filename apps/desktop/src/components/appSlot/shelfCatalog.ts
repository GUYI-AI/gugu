import { declaredPermissions } from '@shared/extensions/catalog'
import { isOwnPage, type ExtensionManifest } from '@shared/extensions/manifest'
import { platform } from '../../platform'
import { fetchInstalledApps, LOCAL_HOST, PHONE_HOST } from '@renderer/features/apps/installed-apps'
import { marketShelf, marketVersionHistory } from '@renderer/features/apps/market-replicas'

/** A shelf entry can advertise tools and skills only when the package contributes them. No environment or private settings. */
export function shelfChoices(manifest: ExtensionManifest, installed: boolean) {
  const common = {
    app: manifest.id,
    name: manifest.name,
    version: manifest.version,
    installed,
    needs: declaredPermissions(manifest).map((p) => p.key),
    page: (manifest.contributes?.tabs ?? []).some((tab) => isOwnPage(manifest, tab)),
  }
  const entries = [{ ...common, kind: 'app' }]
  if (manifest.contributes?.skills) entries.push({ ...common, kind: 'skill' })
  if (manifest.contributes?.mcpServers?.length) entries.push({ ...common, kind: 'connector' })
  return entries
}
async function offers() {
  if (platform.kind === 'capacitor') {
    const { phoneMarketRows, phoneMarketCatalog } = await import('../settings/phoneMarketPage')
    return phoneMarketRows((await phoneMarketCatalog.fetch('phone')).entries, '')
  }
  return (await marketShelf.fetch(LOCAL_HOST)).items
}
export const shelfCatalog = {
  async choices() {
    const [published, installed] = await Promise.all([
      offers().catch(() => null),
      platform.kind === 'electron' ? fetchInstalledApps(LOCAL_HOST).catch(() => null) : null,
    ])
    if (!published && !installed) throw Error('Could not read marketplace')
    return [
      ...(published ?? []).flatMap((item) => shelfChoices(item.manifest, false).map((choice) => ({ ...choice, iconUrl: item.cloud?.iconUrl, firstRun: item.cloud?.firstRun }))),
      ...(installed?.manifests ?? []).flatMap((m) => shelfChoices(m, true)),
    ]
  },
  async capture(item: { app: string; version: string; installed: boolean }) {
    if (platform.kind === 'capacitor') return (await import('./phoneApps')).copyPhoneOffer(item)
    const { rpc } = await import('@renderer/lib/ipc')
    return rpc.extensions.copyForShelf(item)
  },
  async versions(app: string) {
    const history = await marketVersionHistory.fetch(platform.kind === 'capacitor' ? PHONE_HOST : LOCAL_HOST, app)
    return history.filter((item) => !item.yanked).map((item) => item.version)
  },
}
