import { declaredPermissions, localizedManifestText, localizedReleaseNotes } from '@shared/extensions/catalog'
import type { ExtensionManifest } from '@shared/extensions/manifest'
import type { ShelfChoice } from '../../../edition-api/contract/renderer'
import { platform } from '../../platform'
import { getSessionLocaleSnapshot } from '../../session/renderer/localization/locale-store'
import { LOCAL_HOST, PHONE_HOST } from '@renderer/features/apps/installed-apps'
import { marketShelf, marketVersionHistory } from '@renderer/features/apps/market-replicas'

/** A shelf entry can advertise tools and skills only when the package contributes them. No environment or private settings. */
export function shelfChoices(manifest: ExtensionManifest, icon?: string | null): ShelfChoice[] {
  const text = localizedManifestText(manifest, getSessionLocaleSnapshot().resolvedLocale)
  const common = {
    app: manifest.id, name: text.name, summary: text.subtitle, icon, version: manifest.version, installed: false,
    needs: declaredPermissions(manifest).map((p) => p.key),
  }
  const entries: ShelfChoice[] = [{ ...common, kind: 'app' }]
  if (manifest.contributes?.skills) entries.push({ ...common, kind: 'skill' })
  if (manifest.contributes?.mcpServers?.length) entries.push({ ...common, kind: 'connector' })
  return entries
}

async function apps(): Promise<ShelfChoice[]> {
  if (platform.kind === 'capacitor') {
    const { phoneMarketRows, phoneMarketCatalog } = await import('../settings/phoneMarketPage')
    // Everyone's shelf, not this phone's: Apps for computers too.
    const both = await Promise.all((['phone', 'desktop'] as const).map(async (target) => phoneMarketRows((await phoneMarketCatalog.fetch(target)).entries, '')))
    const known = new Map(both.flat().map((item) => [item.manifest.id, item]))
    return [...known.values()].flatMap((item) => shelfChoices(item.manifest, item.cloud.iconUrl))
  }
  return (await marketShelf.fetch(LOCAL_HOST)).items.flatMap((item) => shelfChoices(item.manifest, item.cloud.iconUrl))
}

/** The market's experts, and the account's own. */
async function experts(): Promise<ShelfChoice[]> {
  const [{ expertCatalog, localizedCatalog, withMarket }, { offeredExperts }] = await Promise.all([import('../../lib/experts'), import('@renderer/features/apps/market-experts')])
  const [account, market] = await Promise.all([expertCatalog.fetch(), offeredExperts().catch(() => [])])
  return localizedCatalog(withMarket(account, market), getSessionLocaleSnapshot().resolvedLocale).experts.flatMap((expert): ShelfChoice[] => expert.mine || expert.market ? [{
    kind: 'expert', app: expert.mine ? expert.id : expert.marketId!, name: expert.name, summary: expert.description, icon: expert.avatar,
    version: expert.market?.version ?? '1.0.0', installed: expert.mine, needs: [],
  }] : [])
}

async function agents(): Promise<ShelfChoice[]> {
  const [{ managementAgents }, { marketAgentDescription }] = await Promise.all([
    import('@renderer/lib/stores/agent-replicas'), import('@renderer/features/apps/panel/market-agent-description')])
  let machine: string | null = null
  if (platform.kind !== 'electron') {
    // A phone or a page has no agent programs of its own: a computer of this account says which there are.
    const { devicesModel } = await import('../../store/devicesCache')
    machine = (await devicesModel.fetch()).find((device) => device.is_online)?.device_id ?? null
    if (!machine) return []
  }
  return (await managementAgents.fetch(machine)).map((agent) => ({
    kind: 'agent', app: agent.id, name: agent.name, summary: marketAgentDescription(agent, getSessionLocaleSnapshot().resolvedLocale), version: '1.0.0', installed: false, needs: [],
  }))
}

/** The skills in this computer's library. Which skill one is, is its name: the folder moves between computers. */
async function skills(): Promise<ShelfChoice[]> {
  if (platform.kind !== 'electron') return []
  const { rpc } = await import('@renderer/lib/ipc')
  return Promise.all((await rpc.skillLibrary.list()).map(async (skill) => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(skill.name)))
    return {
      kind: 'skill' as const, app: 'skill-' + [...digest.slice(0, 8)].map((byte) => byte.toString(16).padStart(2, '0')).join(''), name: skill.name,
      summary: skill.description, version: '1.0.0', installed: skill.source.kind !== 'market', needs: ['agents:tools'], skill: skill.dir,
    }
  }))
}

async function expertFile(item: ShelfChoice): Promise<string> {
  const [{ bytesToBase64 }, content] = await Promise.all([
    import('@shared/lib/base64'), import('@renderer/features/apps/market-experts').then((market) => market.expertFile(item.app, item.installed))])
  return bytesToBase64(new TextEncoder().encode(JSON.stringify({ ...content, ...(item.installed ? { name: item.name, description: item.summary || content.description } : {}) })))
}

export const shelfCatalog = {
  /** One part that cannot be read leaves the others. */
  async choices(): Promise<ShelfChoice[]> {
    const parts = await Promise.allSettled([agents(), apps(), skills(), experts()])
    const read = parts.flatMap((part) => part.status === 'fulfilled' ? [part.value] : [])
    if (!read.length) throw (parts[0] as PromiseRejectedResult).reason
    return read.flat()
  },
  async capture(item: ShelfChoice): Promise<string | null> {
    if (item.kind === 'agent') return null
    if (item.kind === 'expert') return expertFile(item)
    if (platform.kind === 'capacitor') return (await import('./phoneApps')).copyPhoneOffer(item)
    const { rpc } = await import('@renderer/lib/ipc')
    return rpc.extensions.copyForShelf({ app: item.app, version: item.version, installed: false, ...(item.skill ? { skill: item.skill } : {}) })
  },
  async versions(app: string) {
    const history = await marketVersionHistory.fetch(platform.kind === 'capacitor' ? PHONE_HOST : LOCAL_HOST, app)
    return history.filter((item) => !item.yanked).map((item) => ({ version: item.version, notes: localizedReleaseNotes(item, getSessionLocaleSnapshot().resolvedLocale) || null }))
  },
}
