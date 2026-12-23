import type { Session } from '@supabase/supabase-js'
import { dataClient } from '@gugu/edition-api/lib/supabase'
import { capabilityOffered } from '@gugu/edition-api/core/cloud/optionalServices'

export interface MigrationStatus { kind: string; can_migrate_back: boolean; previous_teams: { round_id: string; team_name: string }[] }
export interface MigrationQuote { quote_id: string; direction: 'enter' | 'leave'; personal_credits: string; team_cny: string;
  refundable_cny?: string; membership?: { subscription_expires_at?: string | null } | null }
export interface MigrationBlocker {
  ticket_id: string; state: 'active' | 'settling'; agent_id: string | null; agent_name: string | null;
  device_id: string | null; device_name: string | null;
}
export interface MigrationBlockers {
  actor_id: string; generation: string; tickets: MigrationBlocker[];
  devices: { device_id: string; device_name: string }[];
}
interface MigrationResult { receipt: { kind: 'team' | 'personal'; generation: number }; session: Session }
type MigrationEnvelope = { ok?: unknown; data?: unknown; error?: { message?: unknown; code?: unknown } | null }

export class AccountMigrationError extends Error {
  constructor(message: string, readonly code?: string) { super(message) }
}

async function call(input: Record<string, unknown>): Promise<unknown> {
  if (!await capabilityOffered('team_org')) throw new AccountMigrationError('Team organization is not offered by this installation', 'not_offered')
  const result: { data: MigrationEnvelope | null; error: unknown } = await dataClient.functions.invoke('account-migration', { body: input })
  let response = result.data
  if (result.error) {
    const raw = (result.error as { context?: Response }).context
    response = raw ? await raw.json().catch(() => null) : null
  }
  if (response?.ok === true) return response.data
  const { message, code } = response?.error ?? {}
  throw new AccountMigrationError(typeof message === 'string' ? message : 'unavailable', typeof code === 'string' ? code : undefined)
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AccountMigrationError('invalidResponse')
  return value as Record<string, unknown>
}
const decimal = (value: unknown): value is string => typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)
export const accountMigration = {
  async blockers(actor: string): Promise<MigrationBlockers> {
    // Keep the RPC and argument keys literal for the installed-interface contract scan.
    const { data, error }: { data: unknown; error: unknown } = await dataClient.rpc('account_migration_blockers', {})
    if (error) throw new AccountMigrationError('unavailable')
    const value = object(data)
    const nullableText = (x: unknown) => x === null || typeof x === 'string'
    if (value.actor_id !== actor || typeof value.generation !== 'string' || !/^\d+$/.test(value.generation)
      || !Array.isArray(value.tickets) || value.tickets.some((row: MigrationBlocker | null) => !row || typeof row.ticket_id !== 'string'
        || !['active', 'settling'].includes(row.state) || !nullableText(row.agent_id) || !nullableText(row.agent_name)
        || !nullableText(row.device_id) || !nullableText(row.device_name))
      || !Array.isArray(value.devices) || value.devices.some((row: MigrationBlockers['devices'][number] | null) => !row || typeof row.device_id !== 'string' || typeof row.device_name !== 'string')) {
      throw new AccountMigrationError('invalidResponse')
    }
    return value as unknown as MigrationBlockers
  },
  async status(): Promise<MigrationStatus> {
    const data = object(await call({ action: 'status' }))
    if (typeof data.kind !== 'string' || typeof data.can_migrate_back !== 'boolean' || !Array.isArray(data.previous_teams)
      || data.previous_teams.some((row: MigrationStatus['previous_teams'][number] | null) => !row || typeof row.round_id !== 'string' || typeof row.team_name !== 'string')) throw new AccountMigrationError('invalidResponse')
    return data as unknown as MigrationStatus
  },
  async quote(request: Record<string, unknown>): Promise<MigrationQuote> {
    const data = object(await call({ action: 'quote', ...request }))
    if (typeof data.quote_id !== 'string' || !['enter', 'leave'].includes(String(data.direction)) || !decimal(data.personal_credits)
      || !decimal(data.team_cny) || (data.direction === 'leave' && !decimal(data.refundable_cny))) throw new AccountMigrationError('invalidResponse')
    return data as unknown as MigrationQuote
  },
  async commit(quote: MigrationQuote, key: string, actor: string): Promise<MigrationResult> {
    const data = object(await call({ action: 'commit', quote_id: quote.quote_id, idempotency_key: key }))
    const receipt = object(data.receipt), session = object(data.session), user = object(session.user), metadata = object(user.app_metadata)
    if (user.id !== actor || typeof session.access_token !== 'string' || typeof session.refresh_token !== 'string'
      || !Number.isSafeInteger(receipt.generation) || metadata.gugu_identity_generation !== receipt.generation
      || (receipt.kind === 'team' ? metadata.gugu_account_kind !== 'team_member' : receipt.kind !== 'personal' || metadata.gugu_account_kind !== 'personal')) {
      throw new AccountMigrationError('invalidResponse')
    }
    return data as unknown as MigrationResult
  },
}
