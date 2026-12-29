import { lstat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { readAllLines } from '../../jsonl.mjs'
import type { LocalTranscriptSession } from '../../../shared/types/transcripts'

export function codexNames(roots: readonly string[], signal?: AbortSignal) {
  const cache = new Map<string, { stamp: string; names: Map<string, string> }>()
  async function read(root: string) {
    const path = join(root, 'session_index.jsonl')
    try {
      const info = await lstat(path)
      if (!info.isFile()) return
      const stamp = [info.ino, info.mtimeMs, info.size].join(':')
      const previous = cache.get(root)
      if (previous?.stamp === stamp) return previous.names
      const names = new Map<string, string>()
      for await (const line of readAllLines(path, signal)) {
        let row
        try { row = JSON.parse(line) } catch { continue }
        if (typeof row?.id !== 'string' || typeof row.thread_name !== 'string') continue
        const name = row.thread_name.trim()
        if (name) names.set(row.id, name)
        else names.delete(row.id)
      }
      cache.set(root, { stamp, names })
      return names
    } catch {
      signal?.throwIfAborted()
      return
    }
  }
  return async (rows: LocalTranscriptSession[]) => {
    await Promise.all(roots.map(async root => {
      const prefix = join(root, 'sessions') + sep
      const matching = rows.filter(row => row.source === 'codex' && row.filePath.startsWith(prefix))
      if (!matching.length) return
      const names = await read(root)
      for (const row of matching) {
        const title = names?.get(row.providerSessionId)
        if (title) row.title = title
      }
    }))
  }
}
