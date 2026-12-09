import { fetchInChunks } from '@gugu/core/shared/inChunks'
import { currentAuthSessionSignal } from './authSessionLoss'
import { displayIdentityFromRow, type DisplayIdentity } from './displayIdentity'
import { identityDb } from './supabase'
import { readerSignal } from './readLedger'
export const DISPLAY_IDENTITY_SELECT = 'id, gugu_number, display_name, avatar, bio, type, owner_user_id, agent_public, desired_status, removed_at, session_archived_at, session_lifecycle_revision, device_id, category, is_official, local_path, created_at, updated_at, onboarded_at'
async function readActiveDisplayIdentities(query: PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<DisplayIdentity[]> {
  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data ?? []).map(displayIdentityFromRow)
}
/** `reader`: who needs these identities (`@@@read-ledger`). */
export async function readDisplayIdentities(ids: readonly string[], reader: string, signal: AbortSignal = currentAuthSessionSignal()): Promise<DisplayIdentity[]> {
  const tagged = readerSignal(reader, signal)
  const rows = await fetchInChunks([...new Set(ids.filter(Boolean))], async (chunk) => { const { data, error } = await identityDb.from('users').select(DISPLAY_IDENTITY_SELECT).in('id', chunk).abortSignal(tagged); if (error) throw new Error(error.message); return data ?? [] })
  return rows.map(displayIdentityFromRow)
}
export async function readRequiredDisplayIdentities(ids: readonly string[], reader: string): Promise<DisplayIdentity[]> {
  if (ids.some((id) => typeof id !== 'string' || id.trim() === '')) throw new Error('Canonical identity candidate has no id')
  const required = [...new Set(ids)]
  const identities = await readDisplayIdentities(required, reader)
  const byId = new Map(identities.map((identity) => [identity.id, identity]))
  return required.map((id) => { const identity = byId.get(id); if (!identity) throw new Error(`Canonical identity ${id} was not returned`); return identity })
}
/** The owner's agents in the live directory: active_users omits removed and session-archived identities. */
export async function readOwnedDisplayIdentities(ownerUserId: string, signal: AbortSignal = currentAuthSessionSignal()): Promise<DisplayIdentity[]> {
  return readActiveDisplayIdentities(identityDb.from('active_users').select(DISPLAY_IDENTITY_SELECT).eq('type', 'agent').eq('owner_user_id', ownerUserId).abortSignal(signal))
}
/** Every unremoved agent bound to a device, archived ones included: deleting the device takes them all. */
export async function readDeviceDisplayIdentities(deviceId: string): Promise<DisplayIdentity[]> {
  return readActiveDisplayIdentities(identityDb.from('users').select(DISPLAY_IDENTITY_SELECT).is('removed_at', null).eq('type', 'agent').eq('device_id', deviceId).order('display_name'))
}
/**
 * Agent types of the given owned agents: one read of the owner's profiles, kept to `agentIds`, so an
 * archived or removed agent's profile never reaches the caller. A read the server cut short (PostgREST
 * `max_rows`) throws instead of returning part of the list.
 */
export async function readAgentProfileTypes(ownerId: string, agentIds: readonly string[]): Promise<{ id: string; agent_type: 'codex' | 'claude-code' | null }[]> {
  const { data, error, count } = await identityDb.from('agent_profiles').select('id, agent_type', { count: 'exact' }).eq('owner_id', ownerId)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as { id: string; agent_type: 'codex' | 'claude-code' | null }[]
  if (count !== null && count > rows.length) throw new Error(`agent_profiles read returned ${rows.length} of ${count} rows`)
  const wanted = new Set(agentIds)
  return rows.filter((row) => wanted.has(row.id))
}
/** #7348 首次引导走到哪:本人那一行的 onboarded_at(null = 还没走完)。读不到 = throw,门口如实说读不到。 */
export async function readOwnOnboardedAt(userId: string, signal: AbortSignal = currentAuthSessionSignal()): Promise<string | null> { const { data, error } = await identityDb.from('users').select('onboarded_at').eq('id', userId).abortSignal(signal).single(); if (error) throw new Error(error.message); return (data as { onboarded_at: string | null }).onboarded_at }
