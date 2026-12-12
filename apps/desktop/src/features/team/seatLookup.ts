import { useReplica, valueOf } from '@/lib/replica'
import type { ActiveSeat, RosterSeat } from '../../session/shared/team/organization'
import type { CurrentTeamContext, TeamMember } from '../../session/shared/team/types'
import { teamRosterPage } from './replicas'

/** Someone opened from outside the roster page that lists them; `seat` is what the opener already had. */
export type SeatTarget = { id: string; query: string; seat?: ActiveSeat }
export const seatTarget = (seat: ActiveSeat): SeatTarget => ({ id: seat.id, query: String(seat.gugu_number ?? seat.name), seat })

/** That person read again, so their drawer follows every change. */
export function useSeat(context: CurrentTeamContext, target: SeatTarget | null) {
  const reading = useReplica(teamRosterPage, target ? [context.team_id, context.membership_revision,
    { tab: 'active', filter: { query: target.query }, page: 1, pageSize: 100, viewer: context.role }] : null)
  const page = valueOf(reading)
  return { reading, seat: page ? page.rows.find((row): row is ActiveSeat => row.state === 'active' && row.id === target?.id) : target?.seat }
}

/** The row as the member commands take it; nothing for someone who may not give them, or a seat still being set up. */
export function commandMember(row: RosterSeat, admin: boolean): TeamMember | null {
  return admin && row.email && row.state !== 'provisioning' ? {
    id: row.id, name: row.name, role: row.role, email: row.email, revision: row.revision, state: row.state,
    identity_id: 'identity_id' in row ? row.identity_id : null,
  } : null
}
