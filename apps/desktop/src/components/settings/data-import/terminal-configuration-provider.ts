import { i18n } from '@/i18n'
import { replicaAccount } from '@/lib/replica'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { agentHome, readAgentHomeDiff } from '@renderer/features/settings/subscriptions/ensure-agent-home'
import { errorText } from '@renderer/features/settings/subscriptions/subscription-queries'
import type { AgentHomeDiff, AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import type { ImportProvider, ImportResult } from './import-providers'

/**
 * What follows the terminal by itself: files added or changed only there, in a group the person took in. A change on both
 * sides, a deletion, or a group left unticked (hooks are, by default) is asked in the review instead.
 */
const FOLLOWS = new Set(['userAdded', 'userChanged'])
const followed = (diff: AgentHomeDiff, groups: ReadonlySet<string>) =>
  diff.entries.filter((entry) => FOLLOWS.has(entry.state) && groups.has(entry.group))

/** The groups ticked for a CLI's first import, by account, machine and CLI; until the person changes them, every group but hooks. */
type GroupId = AgentHomeScan['groups'][number]['id']
const picks = new Map<string, ReadonlySet<GroupId>>()
const pickKey = (machine: string | null, cli: string) => `${replicaAccount().id}:${machine ?? ''}:${cli}`
export function pickedGroups(machine: string | null, cli: string, available: readonly GroupId[]): GroupId[] {
  const picked = picks.get(pickKey(machine, cli))
  return available.filter((id) => picked ? picked.has(id) : id !== 'hooks')
}
export function pickGroups(machine: string | null, cli: string, groups: Iterable<GroupId>) {
  picks.set(pickKey(machine, cli), new Set(groups))
}

type Preview = { first: GroupId[] } | { diff: AgentHomeDiff; groups: ReadonlySet<string> }

/**
 * A CLI's terminal configuration, as one category of its app. Before the first import it offers the groups the person
 * ticked; the person starts that import, automatic sync never does. After it, the import record holds each file's
 * baseline, so what changed only in the terminal comes along (on Refresh and with automatic sync) and lands in the same
 * results list as every other category; anything that needs a decision waits for the review.
 */
export function terminalConfigurationProvider(cli: string, source: Pick<ImportProvider, 'id' | 'label' | 'iconId' | 'sourceId' | 'sourceLabel'>): ImportProvider {
  // What the last scan of each machine (null: this computer) offered; an import takes exactly that.
  const previews = new Map<string | null, Preview>()
  const provider: ImportProvider = {
    id: `${cli}:configuration`, label: source.label, iconId: source.iconId, category: 'configuration', agentHome: cli,
    sourceId: source.sourceId ?? source.id, sourceLabel: source.sourceLabel ?? source.label,
    supportsAutomaticSync: true,
    async scan(deviceId) {
      previews.delete(deviceId)
      // Read now: `refresh` reads only a home that some surface is showing, and automatic sync runs with none.
      const home = await agentHome.reread(deviceId, cli)
      if (!home?.sourceReadable) return null
      if (home.needsImport) {
        const available = home.groups.filter(({ count }) => count > 0)
        if (!available.length) return null
        const first = pickedGroups(deviceId, cli, available.map(({ id }) => id))
        previews.set(deviceId, { first })
        return { count: available.filter(({ id }) => first.includes(id)).reduce((sum, { count }) => sum + count, 0), pending: false, manualOnly: true }
      }
      const groups = new Set(home.groups.filter((group) => group.imported).map(({ id }) => id))
      const diff = await readAgentHomeDiff(cli, deviceId)
      previews.set(deviceId, { diff, groups })
      // A plugin both sides changed is never taken by itself: it is said, with what the terminal did to it.
      const asks = diff.entries.filter((entry) => entry.group === 'plugins' && groups.has('plugins') && entry.state === 'bothChanged' && !entry.notAgreed)
        .map(({ id, path, switchedOff }) => ({ id, title: path, reason: switchedOff ? 'switched-off' as const : 'both-changed' as const }))
      return { count: followed(diff, groups).length, pending: false, ...(asks.length ? { asks } : {}) }
    },
    capture: () => {
      const captured = new Map(previews)
      return { ...provider, importAll: (deviceId, progress, signal) => run(captured.get(deviceId), deviceId, progress, signal) }
    },
    importAll: (deviceId, progress, signal) => run(previews.get(deviceId), deviceId, progress, signal),
  }
  async function run(snapshot: Preview | undefined, deviceId: string | null,
    onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<ImportResult> {
    const result: ImportResult = { imported: [], entities: [], details: [], existing: 0, failed: 0 }
    if (!snapshot) { onProgress(0, 0); return result }
    signal.throwIfAborted()
    const client = await getAgentConfigRuntimeClient(deviceId)
    if ('first' in snapshot) {
      onProgress(0, snapshot.first.length)
      if (!snapshot.first.length) return result
      const read = await client.importAgentHome({ providerId: cli, groups: snapshot.first })
      if (!read.success) throw new Error(errorText(read.error))
      for (const group of snapshot.first) {
        const entity = { id: `${cli}:${group}`, title: i18n.t(`agentHome.groups.${group}`, { ns: 'main' }), category: 'configuration' as const }
        result.details!.push({ ...entity, status: 'imported' })
        result.entities!.push(entity)
      }
      // A file already changed in Gugu is left as it is: it shows as already there, with why.
      for (const issue of read.data.issues) if (issue.reason === 'kept') {
        result.details!.push({ id: `${cli}:${issue.path}`, title: issue.path, category: 'configuration', status: 'existing',
          reason: i18n.t('agentHome.issue.kept', { ns: 'main' }) })
        result.existing++
      }
      onProgress(snapshot.first.length, snapshot.first.length)
      void agentHome.refresh(deviceId, cli)
      return result
    }
    const entries = followed(snapshot.diff, snapshot.groups)
    onProgress(0, entries.length)
    if (!entries.length) return result
    // The host rechecks each revision, so a file that changed again since the scan is refused, not overwritten.
    const read = await client.reimportAgentHome({ providerId: cli, decisions: entries.map(({ id, revision }) => ({ id, revision })) })
    if (!read.success) throw new Error(errorText(read.error))
    const failed = new Set(read.data.issues.map((issue) => issue.path))
    for (const entry of entries) {
      const ok = !failed.has(entry.path)
      result.details!.push({ id: entry.id, title: entry.path, category: 'configuration', status: ok ? 'imported' : 'failed',
        ...(ok ? {} : { reason: read.data.issues.find((issue) => issue.path === entry.path)?.reason }) })
      if (ok) result.entities!.push({ id: entry.id, title: entry.path, category: 'configuration' })
      else result.failed++
    }
    onProgress(entries.length, entries.length)
    void agentHome.refresh(deviceId, cli)
    return result
  }
  return provider
}

/** The page may include remote homes. Automatic sync supplies this computer's inventory only. */
export function additionalTerminalApps(homes: readonly Pick<AgentHomeScan, 'providerId' | 'name'>[], providers: readonly ImportProvider[]) {
  const covered = new Set(providers.flatMap(({ agentHome }) => agentHome ? [agentHome] : []))
  const names = new Map<string, string>()
  for (const { providerId, name } of homes) {
    if (!covered.has(providerId) && !names.has(providerId)) names.set(providerId, name)
  }
  return [...names].sort()
}

/**
 * A CLI whose only importable part here is its terminal configuration (Kimi, Qwen): an app row of its own, with that one
 * category. One provider per CLI, so the groups its last scan offered stay with it.
 */
const terminalApps = new Map<string, ImportProvider>()
export function terminalAppProvider(cli: string, name: string): ImportProvider {
  let provider = terminalApps.get(cli)
  if (!provider) terminalApps.set(cli, provider = terminalConfigurationProvider(cli, { id: cli, label: name, iconId: cli }))
  return provider
}
