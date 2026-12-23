import { useMemo } from 'react'
import type { ContactUser } from '@gugu/edition-api/core/shared/types/contacts'
import { useReplica, valueOf } from '@gugu/edition-api/lib/replica'
import { useAuth } from '@gugu/edition-api/store/auth'
import { useTeamAccount } from './context'
import { teamColleagues } from './replicas'

/** The team's other members as contacts, read from the directory while a surface that lists them is open. */
export function useTeamColleagues() {
  const userId = useAuth().user?.id
  const reading = useReplica(teamColleagues, useTeamAccount() ? [] : null)
  const members = valueOf(reading)
  const people = useMemo(() => (members ?? []).filter((member) => member.identity_id !== userId)
    .map(({ identity_id, name, avatar }): ContactUser => ({ id: identity_id, display_name: name, avatar, type: 'human' })), [members, userId])
  // Not read yet: no number, ❌ 0.
  return { people, reading, count: members && people.length }
}
