// The page that lifts a refusal is addressed to the person's account: a feedback report carries the failed turn without it.
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} } }))
const failed = { kind: 'error', reason: 'prompt_failed', detail: 'Verify your account to continue.' }
const helpLink = { label: 'Verify your account', url: 'https://accounts.google.com/verify?x=fixture' }
const ended = { source: 'agent', state: 'idle', stopReason: 'error' }
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/feedback-bundle', () => ({
  journalTurns: async () => [{ id: 't1', startedAt: 1, outcome: { ...failed, helpLink }, foreground: { ...ended, _meta: { helpLink, kept: 1 } } }],
  sessionRecordFile: async () => null, currentSessionLogFile: () => null,
}))

it('sends the reported turn with how it failed and no page to open', async () => {
  const { collectSessionFeedback } = await import('../../../../apps/desktop/electron/lib/feedback-bundle')
  const { journal } = await collectSessionFeedback({ sessionId: 's', turn: { id: 't1' } })
  expect(journal!.turns.map((line) => JSON.parse(line))).toEqual([{ id: 't1', startedAt: 1, outcome: failed, foreground: { ...ended, _meta: { kept: 1 } } }])
})
