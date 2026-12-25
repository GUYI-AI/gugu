import { replica } from '@/lib/replica'
import { codexClaimsChanged } from '@shared/core/session-import/codex-tasks'
import { rendererLogger } from '@/lib/log'

import { locateImportProvider } from './import-providers'

const log = rendererLogger('settings/data-import')

/**
 * A source's count and its imported history stay as last read until something says they changed: an import finishing
 * (import-queue), a Codex claim failing verification, the page's 刷新, a scan still indexing (its poll). Opening the page shows them as they are and reads
 * nothing; there is no change feed for the files behind a source, so a source changed outside gugu shows after 刷新.
 */
export const importSourceCounts = replica({
  name: 'settingsImportSourceCounts',
  scope: 'account',
  networkMode: 'always',
  fresh: Infinity,
  refreshJoinsRead: true,
  tags: [codexClaimsChanged.name],
  read: async (_owner, sourceId: string, deviceId: string | null) => {
    const provider = locateImportProvider(sourceId)
    try {
      return provider ? await provider.scan(deviceId) : null
    } catch (error) {
      log.warn({ sourceId, deviceId, error }, 'Import source scan failed')
      throw error
    }
  },
})

export const importedSourceHistory = replica({
  name: 'settingsImportedSourceHistory',
  scope: 'account',
  // Always this computer's own record (`listHistory(null)`).
  networkMode: 'always',
  fresh: Infinity,
  read: async (_owner, sourceId: string) => await locateImportProvider(sourceId)?.listHistory?.(null) ?? [],
})
