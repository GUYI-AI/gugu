import type { BirthGroup } from '@shared/core/sessions/create-session'
import type { EnvironmentImportCategory } from '@shared/core/session-import/environment-import'
import { outsideEnvironmentProviders, withCodexTaskImport } from './environment-import-providers'
import { terminalConfigurationProvider } from './terminal-configuration-provider'
import { rendererLogger } from '@/lib/log'
import { knownImportFailure } from './import-failure-copy'
import { rpcOn } from '@renderer/lib/ipc'
import { resolveImportSource, LOCAL_IMPORT_DEVICE } from '@renderer/features/session-import/import-source'
import {
  LOCAL_SESSION_ENGINE_LABEL,
  LOCAL_SESSION_ENGINE_PROVIDER,
  type LocalSessionEngine,
} from '@shared/core/session-import/session-import'

const log = rendererLogger('settings/data-import')

export type ImportedSession = { title: string; projectId: string | null; sessionId: string }
export type ImportPreparation = { phase: 'copying' | 'history' | 'binding'; startedAt: number }
export type ImportedEntity = { id: string; title: string; category: EnvironmentImportCategory }
export type ImportOutcome = ImportedEntity & { status: 'imported' | 'existing' | 'conflict' | 'skipped' | 'failed'; reason?: string }
export type ImportResult = { details?: ImportOutcome[]; imported: ImportedSession[]; entities?: ImportedEntity[]; attempts?: Record<string, string>; existing: number; failed: number }

/** Something the terminal and Gugu both changed: the row lists it until the person settles it in the review. */
export type ImportAsk = { id: string; title: string; reason: 'switched-off' | 'both-changed' }

export type ImportProvider = {
  id: string
  label: string
  iconId: string
  sourceId?: string
  sourceLabel?: string
  category?: EnvironmentImportCategory
  capture?(seen?: Readonly<Record<string, string>>): ImportProvider
  supportsAutomaticSync?: boolean
  localOnly?: boolean
  historyOnly?: boolean
  /** A source that keeps nothing on this computer until asked: the message the person sends it to write its data out. */
  exportMessage?: string
  /** Said when an import from this provider finishes without failures. */
  doneNoteKey?: 'settings.dataImport.connectorGuideSaved'
  /** The CLI whose terminal configuration this provider imports: its row offers the groups and the review. */
  agentHome?: string
  /**
   * `warning`: an import error message (`<code>:<file>`) for something the scan could not read. `manualOnly`: only the
   * person starts this import (a first import whose choices are theirs); automatic sync leaves it.
   */
  scan(deviceId: string | null): Promise<{ count: number; pending: boolean; verifying?: number; warning?: string; manualOnly?: boolean; asks?: readonly ImportAsk[] } | null>
  openImportedSession?(session: ImportedSession, deviceId: string | null): Promise<void>
  listHistory?(deviceId: string | null): Promise<Array<ImportedSession & { importedAt: number }>>
  importAll(
    deviceId: string | null,
    onProgress: (done: number, total: number, preparation?: ImportPreparation | null) => void,
    signal: AbortSignal,
    /** The group the agents it makes join (the person's pick before importing); only a provider of agents reads it. */
    group?: BirthGroup,
  ): Promise<ImportResult>
}

// Counts come from a single scan per device, even when both source cards ask together.
const scans = new Map<string | null, ReturnType<typeof readTranscriptCounts>>()

function readTranscriptCounts(deviceId: string | null) {
  return rpcOn(deviceId).sessionHistory.list({ status: 'not-imported', limit: 0 })
}

function scanTranscripts(deviceId: string | null) {
  const previous = scans.get(deviceId)
  if (previous) return previous
  const scan = readTranscriptCounts(deviceId).finally(() => { scans.delete(deviceId) })
  scans.set(deviceId, scan)
  return scan
}

function transcriptProvider(engine: LocalSessionEngine): ImportProvider {
  const query = { source: engine, status: 'not-imported' } as const
  return {
    id: engine,
    label: LOCAL_SESSION_ENGINE_LABEL[engine],
    iconId: LOCAL_SESSION_ENGINE_PROVIDER[engine],
    supportsAutomaticSync: true,
    async scan(deviceId) {
      const page = await scanTranscripts(deviceId)
      if (!page.local) return null
      const checking = page.local.codexPending ?? 0
      return {
        count: page.countsBySource[engine],
        pending: page.local.pending > (engine === 'codex' ? 0 : checking),
        ...(engine === 'codex' && checking > 0 && { verifying: checking }),
      }
    },
    async importAll(deviceId, onProgress, signal, group) {
      const result: ImportResult = { imported: [], details: [], existing: 0, failed: 0 }
      const history = rpcOn(deviceId).sessionHistory
      // Read one stable snapshot before inserting anything. Paginating only after
      // each insertion would skip entries as they drop out of the source list.
      const page = await history.list({ ...query, mode: 'fresh', limit: Number.MAX_SAFE_INTEGER })
      const rows = page.rows.flatMap(({ local }) => local?.engine === engine ? [local] : [])
      const source = resolveImportSource(deviceId ?? LOCAL_IMPORT_DEVICE)
      onProgress(0, rows.length)
      for (const [index, row] of rows.entries()) {
        if (signal.aborted) break
        try {
          const imported = await source.importSession({
            engine,
            providerSessionId: row.providerSessionId,
            filePath: row.filePath,
            title: row.title,
            cwd: row.cwd,
            sessionView: source.sessionView,
            ...(group && { birthGroup: group }),
          })
          if (imported.alreadyImported) result.existing++
          else result.imported.push({ title: row.title, projectId: imported.projectId, sessionId: imported.sessionId })
        } catch (error) {
          log.warn({ error, engine }, 'Could not import a session')
          result.failed++
          result.details!.push({ id: row.providerSessionId, title: row.title, category: 'tasks', status: 'failed', reason: knownImportFailure(error) })
        }
        onProgress(index + 1, rows.length)
      }
      return result
    },
  }
}

/** Whether importing from this provider makes agents (its tasks): the person picks the group they go into first. */
export function importsAgents(provider: ImportProvider): boolean {
  return !provider.historyOnly && !provider.agentHome && (provider.category ?? 'tasks') === 'tasks'
}

export const importProviders = (Object.keys(LOCAL_SESSION_ENGINE_LABEL) as LocalSessionEngine[]).flatMap(engine => {
  const sessions = engine === 'codex' ? withCodexTaskImport(transcriptProvider(engine)) : transcriptProvider(engine)
  return [sessions, terminalConfigurationProvider(LOCAL_SESSION_ENGINE_PROVIDER[engine], sessions)]
}).concat(outsideEnvironmentProviders)

const extraProviders = new Map<string, ImportProvider>()

export function locateImportProvider(id: string): ImportProvider | undefined {
  return extraProviders.get(id) ?? importProviders.find((provider) => provider.id === id)
}

export function registerExtraImportProviders(providers: readonly ImportProvider[]): () => void {
  providers.forEach((provider) => extraProviders.set(provider.id, provider))
  return () => providers.forEach((provider) => {
    if (extraProviders.get(provider.id) === provider) extraProviders.delete(provider.id)
  })
}
