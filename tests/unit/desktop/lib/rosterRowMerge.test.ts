// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mergeStoredRoster, type StoredRoster } from '../../../../apps/desktop/src/lib/sync/listAnswers'
import { restoredRoster } from '../../../../apps/desktop/src/lib/sync/rosters'

// Q1320: every window of an account writes the same database. A row one window wrote late must not lower what another
// stored (@@@roster-row-merge): the known version only goes up, and a roster is never lost to a row without one.
const seats = [{ user_id: 'me', role: 'owner' as const, type: 'human', listen_mode: null, joined_seq: 0, last_read_seq: 0 }]
const full = (v: number, owed?: number): StoredRoster => ({ chat_id: 'g1', v, seats, ...(owed === undefined ? {} : { owed }) })
// What an older build stored: seats without join points and reads.
const older = (v: number, owed?: number) => ({ ...full(v, owed), seats: [{ user_id: 'me', role: 'owner' as const, type: 'human', listen_mode: null }] }) as unknown as StoredRoster
const only = (owed: number): StoredRoster => ({ chat_id: 'g1', owed })

describe('a roster row written over another', () => {
  it.each([
    ['an older roster', full(76), full(75), full(76)],
    ['an older version alone', full(76), only(75), full(76)],
    ['the same version alone', full(76), only(76), full(76)],
    ['a newer version alone: the roster stays, the version is owed', full(76), only(77), full(76, 77)],
    ['a newer roster', full(75, 76), full(76), full(76)],
    ['a newer roster short of what is owed', full(75, 77), full(76), full(76, 77)],
    ['versions alone', only(76), only(75), only(76)],
    ['a roster over a version alone it reaches', only(76), full(76), full(76)],
    ['a roster over a newer version alone', only(77), full(75), full(75, 77)],
  ])('%s', (_name, stored, next, merged) => {
    expect(mergeStoredRoster(stored, next)).toEqual(merged)
  })

  it('a roster an older build stored (seats without join points) is a version alone: a newer write wins, an older one keeps its version owed', () => {
    expect(mergeStoredRoster(older(76), full(75))).toEqual(full(75, 76))
    expect(mergeStoredRoster(older(76), full(77))).toEqual(full(77))
  })

  it('restored from disk: a roster with whole seats is held; one an older build stored is its version alone, read again when looked at', () => {
    expect(restoredRoster(full(76))).toEqual({ value: { chat_id: 'g1', v: 76, seats }, v: '76' })
    expect(restoredRoster(older(76, 77))).toEqual({ value: undefined, owed: '77' })
  })

  it('nothing stored, or what an older build stored: the new row', () => {
    expect(mergeStoredRoster(undefined, only(3))).toEqual(only(3))
    expect(mergeStoredRoster({ chat_id: 'g1', v: 'x' }, full(2))).toEqual(full(2))
  })
})
