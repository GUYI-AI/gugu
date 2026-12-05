import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { agentHome, readAgentHomeDiff } from '@renderer/features/settings/subscriptions/ensure-agent-home'
import { errorText } from '@renderer/features/settings/subscriptions/subscription-queries'
import type { AgentHomeDiff } from '@gugu/session-core/workspace-server/agent-config'
import type { ImportProvider, ImportResult } from './import-providers'

/**
 * What follows the terminal by itself: files added or changed only there, in a group the person took in. A change on both
 * sides, a deletion, or a group left unticked (hooks are, by default) is asked in the review instead.
 */
const FOLLOWS = new Set(['userAdded', 'userChanged'])
const followed = (diff: AgentHomeDiff, groups: ReadonlySet<string>) =>
  diff.entries.filter((entry) => FOLLOWS.has(entry.state) && groups.has(entry.group))

/**
 * A CLI's terminal configuration after its first import: the import record holds each file's baseline, so what changed
 * only in the terminal comes along by itself (on Refresh and with automatic sync), and lands in the same results list as
 * every other category. The first import, and anything that needs a decision, stay with the Terminal configuration group.
 */
export function terminalConfigurationProvider(cli: string, source: Pick<ImportProvider, 'id' | 'label' | 'iconId' | 'sourceId' | 'sourceLabel'>): ImportProvider {
  let preview: { diff: AgentHomeDiff; groups: ReadonlySet<string> } | undefined
  const provider: ImportProvider = {
    id: `${cli}:configuration`, label: source.label, iconId: source.iconId, category: 'configuration',
    sourceId: source.sourceId ?? source.id, sourceLabel: source.sourceLabel ?? source.label,
    supportsAutomaticSync: true, localOnly: true,
    async scan(deviceId) {
      if (deviceId) return null
      preview = undefined
      await agentHome.refresh(null, cli)
      const reading = agentHome.peek(null, cli)
      if (reading.state === 'error') throw reading.error
      const home = reading.state === 'value' ? reading.value : null
      if (!home?.sourceReadable || home.needsImport) return null
      const groups = new Set(home.groups.filter((group) => group.imported).map(({ id }) => id))
      preview = { diff: await readAgentHomeDiff(cli, null), groups }
      return { count: followed(preview.diff, groups).length, pending: false }
    },
    capture: () => ({ ...provider, importAll: (deviceId, progress, signal) => run(preview, deviceId, progress, signal) }),
    importAll: (deviceId, progress, signal) => run(preview, deviceId, progress, signal),
  }
  async function run(snapshot: typeof preview, deviceId: string | null,
    onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<ImportResult> {
    const result: ImportResult = { imported: [], entities: [], details: [], existing: 0, failed: 0 }
    const entries = snapshot && !deviceId ? followed(snapshot.diff, snapshot.groups) : []
    onProgress(0, entries.length)
    if (!entries.length) return result
    signal.throwIfAborted()
    const client = await getAgentConfigRuntimeClient(null)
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
    void agentHome.refresh(null, cli)
    return result
  }
  return provider
}
