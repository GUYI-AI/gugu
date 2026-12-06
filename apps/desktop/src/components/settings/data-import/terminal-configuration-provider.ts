import { i18n } from '@/i18n'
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

/** The groups ticked for a CLI's first import, by machine and CLI; until the person changes them, every group but hooks. */
type GroupId = AgentHomeScan['groups'][number]['id']
const picks = new Map<string, ReadonlySet<GroupId>>()
export function pickedGroups(machine: string | null, cli: string, available: readonly GroupId[]): GroupId[] {
  const picked = picks.get(`${machine ?? ''}:${cli}`)
  return available.filter((id) => picked ? picked.has(id) : id !== 'hooks')
}
export function pickGroups(machine: string | null, cli: string, groups: Iterable<GroupId>) {
  picks.set(`${machine ?? ''}:${cli}`, new Set(groups))
}
/** Whether the first import references the terminal's sign-in (a CLI that declares one); ticked until the person unticks it. */
const signIns = new Map<string, boolean>()
export const pickedSignIn = (machine: string | null, cli: string) => signIns.get(`${machine ?? ''}:${cli}`) ?? true
export function pickSignIn(machine: string | null, cli: string, signIn: boolean) {
  signIns.set(`${machine ?? ''}:${cli}`, signIn)
}

type Preview = { first: GroupId[]; signIn?: boolean } | { diff: AgentHomeDiff; groups: ReadonlySet<string> }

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
      await agentHome.refresh(deviceId, cli)
      const reading = agentHome.peek(deviceId, cli)
      if (reading.state === 'error') throw reading.error
      const home = reading.state === 'value' ? reading.value : null
      if (!home?.sourceReadable) return null
      if (home.needsImport) {
        const available = home.groups.filter(({ count }) => count > 0)
        if (!available.length && !home.offersSignIn) return null
        const first = pickedGroups(deviceId, cli, available.map(({ id }) => id))
        // A ticked Sign-in is one item of its own: it can be the whole import.
        const signIn = home.offersSignIn ? pickedSignIn(deviceId, cli) : undefined
        previews.set(deviceId, { first, ...(signIn === undefined ? {} : { signIn }) })
        return { count: available.filter(({ id }) => first.includes(id)).reduce((sum, { count }) => sum + count, signIn ? 1 : 0), pending: false, manualOnly: true }
      }
      const groups = new Set(home.groups.filter((group) => group.imported).map(({ id }) => id))
      const diff = await readAgentHomeDiff(cli, deviceId)
      previews.set(deviceId, { diff, groups })
      return { count: followed(diff, groups).length, pending: false }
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
      const items = [...snapshot.first.map((group) => ({ id: `${cli}:${group}`, key: `agentHome.groups.${group}` })),
        ...(snapshot.signIn ? [{ id: `${cli}:sign-in`, key: 'agentHome.signIn' }] : [])]
      onProgress(0, items.length)
      if (!items.length) return result
      const read = await client.importAgentHome({ providerId: cli, groups: snapshot.first, ...(snapshot.signIn === undefined ? {} : { signIn: snapshot.signIn }) })
      if (!read.success) throw new Error(errorText(read.error))
      for (const { id, key } of items) {
        const entity = { id, title: i18n.t(key, { ns: 'main' }), category: 'configuration' as const }
        result.details!.push({ ...entity, status: 'imported' })
        result.entities!.push(entity)
      }
      onProgress(items.length, items.length)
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
