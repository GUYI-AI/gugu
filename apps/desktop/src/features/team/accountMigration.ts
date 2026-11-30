import type { Session } from '@supabase/supabase-js'
import { dataClient } from '@/lib/supabase'

export interface MigrationStatus { kind: string; can_migrate_back: boolean; previous_teams: { round_id: string; team_name: string }[] }
export interface MigrationQuote { quote_id: string; direction: 'enter' | 'leave'; personal_credits: string; team_cny: string;
  refundable_cny?: string; membership?: { subscription_expires_at?: string | null } | null }
export interface MigrationResult { receipt: { kind: 'team' | 'personal'; generation: number }; session: Session }

export class AccountMigrationError extends Error {
  constructor(message: string, readonly code?: string) { super(message) }
}

async function call(input: Record<string, unknown>): Promise<unknown> {
  const result = await dataClient.functions.invoke('account-migration', { body: input })
  let response = result.data
  if (result.error) {
    const raw = (result.error as { context?: Response }).context
    response = raw ? await raw.json().catch(() => null) : null
  }
  if (!response || response.ok !== true) {
    throw new AccountMigrationError(typeof response?.error?.message === 'string' ? response.error.message : 'unavailable',
      typeof response?.error?.code === 'string' ? response.error.code : undefined)
  }
  return response.data
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AccountMigrationError('invalidResponse')
  return value as Record<string, unknown>
}
const decimal = (value: unknown): value is string => typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)
export const accountMigration = {
  async status(): Promise<MigrationStatus> {
    const data = object(await call({ action: 'status' }))
    if (typeof data.kind !== 'string' || typeof data.can_migrate_back !== 'boolean' || !Array.isArray(data.previous_teams)
      || data.previous_teams.some(row => !row || typeof row.round_id !== 'string' || typeof row.team_name !== 'string')) throw new AccountMigrationError('invalidResponse')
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
