import { fetchInChunks } from '@gugu/core/shared/inChunks'
import { currentAuthSessionSignal } from './authSessionLoss'
import { displayIdentityFromRow, type DisplayIdentity } from './displayIdentity'
import { identityDb } from './supabase'
const IDENTITY_COLUMNS = 'id, gugu_number, display_name, avatar, bio, type, owner_user_id, desired_status, removed_at, session_archived_at, session_lifecycle_revision, device_id, category, is_official, created_at, updated_at, onboarded_at'
// @@@identity-local-path - identity.users.local_path is always null: a trigger keeps the folder in identity.agent_paths,
// which its owner alone reads. A read embeds it there.
export const DISPLAY_IDENTITY_SELECT = `${IDENTITY_COLUMNS}, ...agent_paths(local_path)`
// identity.directory is identity.users as this account may read it, plus `openable` (@@@open-to-me): people are read there.
const DIRECTORY_SELECT = `${DISPLAY_IDENTITY_SELECT}, openable`
async function readActiveDisplayIdentities(query: PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<DisplayIdentity[]> {
  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data ?? []).map(displayIdentityFromRow)
}
export async function readDisplayIdentities(ids: readonly string[], signal: AbortSignal = currentAuthSessionSignal()): Promise<DisplayIdentity[]> {
  const rows = await fetchInChunks([...new Set(ids.filter(Boolean))], async (chunk) => { const { data, error } = await identityDb.from('directory').select(DIRECTORY_SELECT).in('id', chunk).abortSignal(signal); if (error) throw new Error(error.message); return data ?? [] })
  return rows.map(displayIdentityFromRow)
}
export async function readRequiredDisplayIdentities(ids: readonly string[], signal?: AbortSignal): Promise<DisplayIdentity[]> {
  if (ids.some((id) => typeof id !== 'string' || id.trim() === '')) throw new Error('Canonical identity candidate has no id')
  const required = [...new Set(ids)]
  const identities = await readDisplayIdentities(required, signal)
  const byId = new Map(identities.map((identity) => [identity.id, identity]))
  return required.map((id) => { const identity = byId.get(id); if (!identity) throw new Error(`Canonical identity ${id} was not returned`); return identity })
}
/** The owner's agents in the live directory: removed and session-archived identities are left out. */
export async function readOwnedDisplayIdentities(ownerUserId: string, signal: AbortSignal = currentAuthSessionSignal()): Promise<DisplayIdentity[]> {
  return readActiveDisplayIdentities(identityDb.from('directory').select(DIRECTORY_SELECT).is('removed_at', null).is('session_archived_at', null).eq('type', 'agent').eq('owner_user_id', ownerUserId).abortSignal(signal))
}
/** Whether this person ever had an agent: removed and archived ones keep their row, and count. */
export async function readEverOwnedAgent(ownerUserId: string, signal: AbortSignal = currentAuthSessionSignal()): Promise<boolean> {
  const { data, error } = await identityDb.from('users').select('id').eq('type', 'agent').eq('owner_user_id', ownerUserId).limit(1).abortSignal(signal)
  if (error) throw new Error(error.message)
  return data.length > 0
}
/** Every unremoved agent bound to a device, archived ones included: deleting the device takes them all. */
export async function readDeviceDisplayIdentities(deviceId: string): Promise<DisplayIdentity[]> {
  return readActiveDisplayIdentities(identityDb.from('directory').select(DIRECTORY_SELECT).is('removed_at', null).eq('type', 'agent').eq('device_id', deviceId).order('display_name'))
}
/** #7348 首次引导走到哪:本人那一行的 onboarded_at(null = 还没走完)。读不到 = throw,门口如实说读不到。 */
export async function readOwnOnboardedAt(userId: string, signal: AbortSignal = currentAuthSessionSignal()): Promise<string | null> { const { data, error } = await identityDb.from('users').select('onboarded_at').eq('id', userId).abortSignal(signal).single(); if (error) throw new Error(error.message); return (data as { onboarded_at: string | null }).onboarded_at }
