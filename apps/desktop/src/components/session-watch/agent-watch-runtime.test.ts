import { expect, it } from 'vitest'
import { applyBatch, emptyAgentWatchTimeline } from './agent-watch-store'

const cursor = { epoch: 'record', seq: 4 }
const runtime = { lifecycle: 'working' as const, activeTurnId: 'turn', generating: true, backgroundAgentCount: 0 }
const empty = { from: cursor.seq, cursor, turns: [], removedTurnIds: [], settlements: [] }

it('keeps the running turn when a publication fails and when its acknowledgement arrives', () => {
  const watching = { ...emptyAgentWatchTimeline(), cursor, runtime }
  const failed = applyBatch(watching, { ...empty, nativePublicationFailures: ['input'] })
  expect(failed.runtime).toBe(runtime)
  expect(failed.nativePublicationFailures).toEqual(['input'])

  const acknowledged = applyBatch(failed, { ...empty, nativePublicationFailures: [] })
  expect(acknowledged.runtime).toBe(runtime)
  expect(acknowledged.nativePublicationFailures).toEqual([])
  expect(acknowledged.cursor).toEqual(cursor)
})

it('takes an explicit runtime at the current cursor and clears it when the record advances without one', () => {
  const watching = applyBatch({ ...emptyAgentWatchTimeline(), cursor }, { ...empty, runtime })
  expect(watching.runtime).toBe(runtime)
  const next = { ...cursor, seq: cursor.seq + 1 }
  const ended = applyBatch(watching, { ...empty, cursor: next, nativePublicationFailures: [] })
  expect(ended.runtime).toBeNull()
  expect(applyBatch(ended, { ...empty, cursor: next, from: next.seq, nativePublicationFailures: ['input'] }).runtime).toBeNull()
})
