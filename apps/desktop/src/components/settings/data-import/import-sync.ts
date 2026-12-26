import { syncCategoryEnabled } from './environment-import-view'
import { i18n } from '@/i18n'
import { sessionCoordinator } from '@/lib/sessionCoordinator'
import { fetchAppSettingValue } from '@renderer/features/settings/app-settings-client'
import { rendererLogger } from '@/lib/log'
import { agentConfigImportHomes } from '@renderer/features/settings/subscriptions/ensure-agent-home'
import { importProviders, type ImportProvider } from './import-providers'
import { additionalTerminalApps, terminalAppProvider } from './terminal-configuration-provider'
import { enqueueImport } from './import-queue'

const INTERVAL = 10 * 60_000
const log = rendererLogger('data-import-sync')
const activeScans = new Set<string>()

function connected(sources: readonly string[], provider: ImportProvider): boolean {
  return sources.includes(provider.id) || !!provider.sourceId && sources.includes(provider.sourceId)
}

async function localProviders(sources: readonly string[], configuration: boolean) {
  if (!configuration || sources.every(id => importProviders.some(provider => provider.id === id || provider.sourceId === id))) return importProviders
  try {
    const homes = await agentConfigImportHomes.reread(null)
    const apps = additionalTerminalApps(homes, importProviders).map(([cli, name]) => terminalAppProvider(cli, name))
    return [...importProviders, ...apps]
  } catch (error) {
    log.warn({ error }, 'Could not read local terminal import sources')
    return importProviders
  }
}

export async function syncImports(ownerId: string, signal?: AbortSignal): Promise<void> {
  const stillSignedIn = () => !signal?.aborted && sessionCoordinator.getSnapshot().user?.id === ownerId
  if (!stillSignedIn() || activeScans.has(ownerId)) return
  activeScans.add(ownerId)
  try {
    const settings = await fetchAppSettingValue('dataImport')
    const preferences = settings.owners[ownerId]
    if (!preferences?.automatic || !stillSignedIn()) return
    const t = i18n.getFixedT(null, 'main')
    const providers = await localProviders(preferences.sources, syncCategoryEnabled(preferences.categories, 'configuration'))
    for (const provider of providers) {
      if (!stillSignedIn()) break
      const selected = syncCategoryEnabled(preferences.categories, provider.category)
      if (!provider.supportsAutomaticSync || !connected(preferences.sources, provider) || !selected) continue
      try {
        let reading = await provider.scan(null)
        while (reading?.pending && stillSignedIn()) {
          await new Promise((resolve) => setTimeout(resolve, 1200))
          if (!stillSignedIn()) break
          reading = await provider.scan(null)
        }
        const latest = await fetchAppSettingValue('dataImport')
        const latestPreferences = latest.owners[ownerId]
        if (!latestPreferences?.automatic || !stillSignedIn()) break
        if (!connected(latestPreferences.sources, provider) || !syncCategoryEnabled(latestPreferences.categories, provider.category)) continue
        if (reading?.count && !reading.manualOnly) enqueueImport(ownerId, {
          provider, automatic: true, seen: latestPreferences.categoryAttempts?.[provider.id],
          devices: [{ deviceId: null, deviceName: t('settings.dataImport.thisComputer'), count: reading.count }],
        }, t)
      } catch (error) {
        log.warn({ error, provider: provider.id }, 'Could not scan an import source')
      }
    }
  } catch (error) {
    log.warn({ error }, 'Could not read automatic import settings')
  } finally {
    activeScans.delete(ownerId)
  }
}

export function startImportSync(ownerId: string, signal: AbortSignal): void {
  if (signal.aborted) return
  const run = () => { void syncImports(ownerId, signal) }
  const timer = setInterval(run, INTERVAL)
  signal.addEventListener('abort', () => clearInterval(timer), { once: true })
  run()
}
