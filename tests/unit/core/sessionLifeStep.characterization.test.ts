import { expect, it } from 'vitest'
import { hydrateLife, step } from '../../../packages/core/src/local/session-life/step.ts'
import type { Attempt, AuthEpoch, Gen, Seq } from '../../../packages/core/src/local/session-life/types.ts'
import { pending } from './sessionLife/cases'

const next: Gen = { auth: 1 as AuthEpoch, attempt: 2 as Attempt }

it('applies the persisted stop barrier after sign-in and clears it before a newer row starts', () => {
  const prior = { reason: 'user-stop' as const, barrier: 10 as Seq }
  const state = hydrateLife({ archived: false, hold: { reason: 'sign-out', ownerUserId: 'owner', prior } })
  const event = { k: 'signed-in', userId: 'owner' } as const

  expect(step(state, event, pending([5, 10]), { next })).toEqual([
    { kind: 'dormant', hold: prior, lastExit: null }, [{ e: 'write-hold', hold: prior }],
  ])
  expect(step(state, event, pending([10, 11]), { next })).toEqual([
    { kind: 'starting', gen: next, progress: { at: 'identity', have: {} }, told: null },
    [{ e: 'write-hold', hold: null }, { e: 'run-stage', gen: next, at: 'identity', have: {} }],
  ])
})

it('tears down the failed generation before clearing the hold for a new configuration', () => {
  const gen: Gen = { auth: next.auth, attempt: 1 as Attempt }
  const cause = { name: 'TeardownFault', message: 'Fixture teardown failed' }
  const residue = { gen, have: { identity: { kind: 'private' as const } } }
  const [failed] = step(hydrateLife({ archived: false, hold: null }), {
    k: 'fault', run: null, cause, unreleased: residue,
  }, pending([3]), { next })

  expect(step(failed, { k: 'interrupt', reason: 'reconfigure' }, pending([3]), { next })).toEqual([
    { kind: 'dormant', hold: null, lastExit: null },
    [{ e: 'teardown', ...residue }, { e: 'write-hold', hold: null }],
  ])
})

it('holds a creation turn that arrives after the stop pressed on it', () => {
  // The stop reached the host while the workspace was still being prepared: nothing was queued yet.
  const [stopped] = step(hydrateLife({ archived: false, hold: null }), { k: 'interrupt', reason: 'user-stop' }, pending([]), { next })
  expect(stopped).toEqual({ kind: 'dormant', hold: { reason: 'user-stop', barrier: null }, lastExit: null })

  const held = { reason: 'user-stop' as const, barrier: 1 as Seq }
  expect(step(stopped, { k: 'deliver', seq: 1 as Seq, creation: true }, pending([1]), { next })).toEqual([
    { kind: 'dormant', hold: held, lastExit: null }, [{ e: 'write-hold', hold: held }],
  ])
  // A message sent after the stop still starts the session.
  expect(step(stopped, { k: 'deliver', seq: 1 as Seq }, pending([1]), { next })[0]).toMatchObject({ kind: 'starting' })
})

it('a stop still settling keeps a delivery for its held rows; a start lets the stop go once it has stopped', () => {
  const q = pending([5, 10])
  // A first message stopped while its session starts: the stop holds every row so far.
  const [starting] = step(hydrateLife({ archived: false, hold: null }), { k: 'deliver', seq: 5 as Seq }, q, { next })
  const [stopping] = step(starting, { k: 'interrupt', reason: 'user-stop' }, q, { next })
  expect(stopping).toMatchObject({ kind: 'stopping', destination: { kind: 'held', hold: { reason: 'user-stop', barrier: 10 } } })

  expect(step(stopping, { k: 'deliver', seq: 5 as Seq }, q, { next })[0]).toBe(stopping)
  const [restart] = step(stopping, { k: 'start', origin: 'user-open' }, q, { next })
  expect(restart).toMatchObject({ kind: 'stopping', destination: { kind: 'rest', wakeAfter: true } })
  const [after, effects] = step(restart, { k: 'settled', gen: next }, q, { next })
  expect(after.kind).toBe('starting')
  expect(effects).toContainEqual({ e: 'write-hold', hold: null })
})
