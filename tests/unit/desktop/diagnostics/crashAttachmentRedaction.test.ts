// The logs a desktop crash report attaches go through the same rule as its text; other feedback keeps its own.
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} } }))
const V = 'Qm4Zt9Lx2Vb7Kp3Nd8Rf'
const line = `peer 203.0.113.7 sent bearer ${V}; retry ?access_token=${V}&page=2`
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ currentLogFile: () => null }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/feedback-bundle', () => ({
  journalTurns: async () => [{ id: 't1', startedAt: 1, note: line }], sessionRecordFile: async () => null, currentSessionLogFile: () => null,
}))

async function journal(keysOnly: boolean) {
  const { collectSessionFeedback } = await import('../../../../apps/desktop/electron/lib/feedback-bundle')
  return (await collectSessionFeedback({ sessionId: 's', keysOnly })).journal!.turns.join('\n')
}

it('takes out only keys and tokens from a crash report’s logs', async () => {
  const text = await journal(true)
  expect(text).not.toContain(V)
  expect(text).toContain('peer 203.0.113.7')
  expect(text).toContain('&page=2')
})

it('keeps addresses out of other feedback', async () => {
  expect(await journal(false)).not.toContain('203.0.113.7')
})
