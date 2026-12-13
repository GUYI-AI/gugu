import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSessionRecordSource, type RecordEntry, type SessionRecordLocator } from '@gugu/session-core/session-record'

/**
 * The records of every harness the repository holds a fixture of, decoded by that harness's own source: what a host
 * timeline is fed. A test that follows a timeline runs over all of them with one set of assertions, so a rule that
 * holds for one harness's records only shows as a failure here, not as a branch in the reader.
 */
const FIXTURES = fileURLToPath(new URL('../../packages/session-core/src/session-record/__fixtures__/', import.meta.url))

type Harness = SessionRecordLocator['harness']
/** Where a harness keeps a session's record under its root, and the field of a record line that names the session. */
type Line = { sessionId?: unknown; id?: unknown; payload?: { id?: unknown }; data?: { sessionId?: unknown } }
const LAYOUT: Record<string, { harness: Harness; id: (line: Line) => unknown; file: (root: string, id: string) => string }> = {
  claude: { harness: 'claude', id: (line) => line.sessionId, file: (root, id) => join(root, '-work-repo', `${id}.jsonl`) },
  codex: { harness: 'codex', id: (line) => line.payload?.id, file: (root, id) => join(root, '2026', '06', '18', `rollout-2026-06-18T07-03-21-${id}.jsonl`) },
  codebuddy: { harness: 'codebuddy', id: (line) => line.sessionId, file: (root, id) => join(root, 'project', `${id}.jsonl`) },
  copilot: { harness: 'copilot', id: (line) => line.data?.sessionId, file: (root, id) => join(root, id, 'events.jsonl') },
  pi: { harness: 'pi', id: (line) => line.id, file: (root, id) => join(root, '--work--', `2026-08-28T06-16-23-489Z_${id}.jsonl`) },
  qwen: { harness: 'qwen', id: (line) => line.sessionId, file: (root, id) => join(root, 'project', 'chats', `${id}.jsonl`) },
}

export const HARNESS_RECORDS = [
  'claude-session', 'claude-rewound-session', 'claude-revert-resend', 'claude-revert-noresend', 'claude-steered-session',
  'codex-rollout', 'codex-rolled-back', 'codex-steered-rollout',
  'codebuddy-session', 'copilot-aborted', 'copilot-error', 'copilot-subagent', 'pi-session-aborted', 'pi-session-error', 'qwen-session',
] as const

export type HarnessRecord = { name: string; harness: Harness; entries: RecordEntry[] }

/** One fixture's entries, in record order. */
export async function harnessRecord(name: string): Promise<HarnessRecord> {
  const layout = LAYOUT[name.split('-')[0]!]!
  const text = await readFile(join(FIXTURES, `${name}.jsonl`), 'utf8')
  const lines = text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as Line)
  // A record that does not name its session is found by its file name alone.
  const id = lines.map(layout.id).find((named): named is string => typeof named === 'string') ?? '00000000-0000-4000-8000-000000000000'
  const root = await mkdtemp(join(tmpdir(), `harness-record-${name}-`))
  try {
    const file = layout.file(root, id)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
    const source = createSessionRecordSource({ harness: layout.harness, providerSessionId: id, roots: [root] }, { readMode: 'snapshot' })
    const entries: RecordEntry[] = []
    try {
      // A source that finds a fork it did not know reads the record again from the start.
      await source.start({ onEntries: (read) => { entries.push(...read) }, onReset: () => { entries.length = 0 } })
    } finally {
      source.stop()
    }
    return { name, harness: layout.harness, entries }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
