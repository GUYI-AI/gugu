import { useRef } from 'react'
import { creditDecimal, creditUnits } from '@gugu/core/billing/creditAmount'
import type { CreditDecimal } from '@gugu/core/billing/creditAmount'
import type { TeamCapChange, TeamCapResult, TeamDirectoryUsageMember } from './types'

export function parseTeamCap(value: string, unlimited: boolean): CreditDecimal | null {
  if (unlimited) return null
  const cap = creditDecimal(value.trim())
  if (creditUnits(cap) < 0n) throw new RangeError('Negative monthly cap')
  return cap
}

/** Repeating the same command after a lost response keeps its key. An edited command gets a new key. */
export function useTeamCommandKey() {
  const last = useRef<{ signature: string; key: string } | null>(null)
  return (input: unknown) => {
    const signature = JSON.stringify(input)
    if (last.current?.signature !== signature) last.current = { signature, key: crypto.randomUUID() }
    return last.current.key
  }
}


export function sameTeamCap(left: CreditDecimal | null, right: CreditDecimal | null): boolean {
  if (left === null || right === null) return left === right
  return creditUnits(left) === creditUnits(right)
}

export function exactTeamCapReceipt(change: TeamCapChange, rows: TeamCapResult[]): TeamCapResult | undefined {
  const [receipt] = rows
  return rows.length === 1 && receipt?.member_id === change.member_id && receipt.revision === change.expected_revision + 1
    && sameTeamCap(receipt.cap_credits, change.cap_credits) ? receipt : undefined
}


export type CapObservationFloor = { revision: number; cap: CreditDecimal | null }
export type CapSeatObservation = CapObservationFloor & { awaitingRead: boolean }

export function capSeatNeedsRead(seat: CapSeatObservation | undefined, row: TeamDirectoryUsageMember) {
  return Boolean(seat && (seat.awaitingRead || !capObservationIsConsistent(seat, row)))
}
export function capObservationIsConsistent(floor: CapObservationFloor, row: TeamDirectoryUsageMember) {
  return row.cap_revision > floor.revision
    || (row.cap_revision === floor.revision && sameTeamCap(row.cap_credits, floor.cap))
}
