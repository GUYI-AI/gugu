// The page that lifts a refusal is addressed to the person's account: a feedback report carries the failed turn without it.
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} } }))
const failed = { kind: 'error', reason: 'prompt_failed', detail: 'Verify your account to continue.' }
const helpLink = { label: 'Verify your account', url: 'https://accounts.google.com/verify?x=fixture' }
const ended = { source: 'agent', state: 'idle', stopReason: 'error' }
type Entry = { id: string; startedAt: number; endedAt?: number }
const journalTurns = vi.fn<() => Promise<Entry[]>>()
const sessionRecordFile = vi.fn(async () => null)
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ currentLogFile: () => null }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/feedback-bundle', () => ({
  journalTurns, sessionRecordFile, currentSessionLogFile: () => null,
}))

const turns = [
  { id: 't1', startedAt: 1, endedAt: 5 },
  { id: 't1', startedAt: 10, endedAt: 15 },
  { id: 't1', startedAt: 20, endedAt: 25 },
]

async function report(turn: { id: string; startedAt?: number }, entries: Entry[] = turns) {
  const { collectSessionFeedback } = await import('../../../../apps/desktop/electron/lib/feedback-bundle')
  journalTurns.mockResolvedValueOnce(entries)
  sessionRecordFile.mockClear()
  return collectSessionFeedback({ sessionId: 's', turn })
}

it('ends at the reported occurrence when a runtime id repeats', async () => {
  const { journal } = await report({ id: 't1', startedAt: 10 })
  expect(journal?.matchedBy).toBe('id')
  expect(journal?.turns.map(line => JSON.parse(line))).toEqual(turns.slice(0, 2))
})

it('matches a reconstructed turn with a different id by its unique time interval', async () => {
  const { journal } = await report({ id: 'native', startedAt: 12 })
  expect(journal?.matchedBy).toBe('time')
  expect(journal?.turns.map(line => JSON.parse(line))).toEqual(turns.slice(0, 2))
})

it.each([{ id: 't1' }, { id: 't1', startedAt: 12 }, { id: 'missing', startedAt: 30 }])(
  'does not send other history for an ambiguous or missing turn %o', async turn => {
    const { journal, record } = await report(turn)
    expect(journal).toEqual({ turnId: turn.id, matchedBy: null, turns: [] })
    expect(record).toBeNull()
    expect(sessionRecordFile).not.toHaveBeenCalled()
  },
)

it('does not guess between overlapping time intervals', async () => {
  const { journal } = await report({ id: 'native', startedAt: 12 }, [...turns, { id: 'parallel', startedAt: 11, endedAt: 13 }])
  expect(journal?.turns).toEqual([])
})

it('sends the reported turn with how it failed and no page to open', async () => {
  const entry = { id: 't1', startedAt: 1, outcome: { ...failed, helpLink }, foreground: { ...ended, _meta: { helpLink, kept: 1 } } }
  const { journal } = await report({ id: 't1' }, [entry])
  expect(journal!.turns.map((line) => JSON.parse(line))).toEqual([{ id: 't1', startedAt: 1, outcome: failed, foreground: { ...ended, _meta: { kept: 1 } } }])
})
