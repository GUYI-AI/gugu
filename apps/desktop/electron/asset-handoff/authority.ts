import { z } from 'zod'
import type { RuntimeAuthProvider } from '@gugu/core'
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { edition } from '@gugu/edition/main'
import type { Contribution } from '../../shared/asset-handoff'

export type ReadAuth = RuntimeAuthProvider['getAuth']
export type SourceIdentity = Pick<Contribution, 'accountId' | 'deviceId' | 'memberId' | 'memberRevision' | 'teamId'>
export type DeviceFor = (owner: string) => Promise<string | null>

const name = z.string().min(1)
const revision = z.number().int().nonnegative()
const authority = z.object({
  account_id: name, device_id: name, team_id: name, member_id: name, member_revision: revision,
  agents: z.array(z.object({ id: name, name: z.string().nullable(), revision })),
})

/** The account running this process is authoritative. Neither a renderer nor a remote caller names it. */
export async function personalSources(readAuth: ReadAuth, deviceFor: DeviceFor) {
  const { schema, memberCapability } = edition.managedHost ?? {}
  if (!schema || !memberCapability || !await capabilityOffered(memberCapability) || !await capabilityOffered('managed_host')) {
    throw new Error('Unavailable')
  }
  const auth = await readAuth()
  if (!auth?.userId || !auth.accessToken) throw new Error('Signed out')
  const accountId = auth.userId
  const deviceId = await deviceFor(accountId)
  if (!deviceId) throw new Error('No local device')
  async function accessToken() {
    const next = await readAuth()
    if (next?.userId !== accountId || !next.accessToken || await deviceFor(accountId) !== deviceId) {
      throw new Error('Device or account changed')
    }
    return next.accessToken
  }
  const client = createGuguSupabaseClient({ schema, accessToken })
  const { data, error } = await client.rpc('team_asset_personal', { p_device_id: deviceId })
  const row = authority.safeParse(data)
  if (error || !row.success || row.data.account_id !== accountId || row.data.device_id !== deviceId) {
    throw new Error('Unavailable')
  }
  const { member_id: memberId, team_id: teamId, member_revision: memberRevision, agents } = row.data
  const owner: SourceIdentity = { accountId, deviceId, teamId, memberId, memberRevision }
  return { owner, agents, client, accessToken, memberCapability }
}

export function sameOwner(a: SourceIdentity, b: SourceIdentity) {
  return a.accountId === b.accountId && a.deviceId === b.deviceId && a.teamId === b.teamId &&
    a.memberId === b.memberId && a.memberRevision === b.memberRevision
}
