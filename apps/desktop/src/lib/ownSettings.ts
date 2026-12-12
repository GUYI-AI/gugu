import {
  readUserSettingsConfig,
  updateUserSettingsConfig,
  updateUserSettingsKey,
  type SettingsTableClient,
  type VersionedSettingsTableClient,
} from '@gugu/core/cloud/userSettings'
import type { GuguSettingsRow, GuguSettingsScope } from '@gugu/core/shared/types/chat'
import { replica, replicaAccount, useReplica, type Reading } from './replica'
import { identityDb } from './supabase'

const client = identityDb as unknown as SettingsTableClient & VersionedSettingsTableClient
type Scope = GuguSettingsScope

const readRow = (userId: string, scope: Scope, signal?: AbortSignal) => readUserSettingsConfig(client, userId, scope, signal)

/**
 * The signed-in account's own settings rows (identity.user_settings), one reading per scope. Occupation, first-run
 * progress and hints, file storage, the product tour and the sample project are keys of the same rows: their readers
 * share one read (a read on its way serves everyone who asks meanwhile), and a write puts the row the server saved back,
 * so the next reader needs no read at all.
 */
export const ownSettings = replica({
  name: 'ownSettings',
  scope: 'account',
  networkRead: ({ signal }, userId: string, scope: Scope) => readRow(userId, scope, signal),
  fresh: 10_000,
  // ❌ A retry here: the data client already reads a failed request again quietly (postgrest-js, 1 s / 2 s / 4 s); a second
  // layer multiplies how long a failure takes to be said (the account page: about 32 s instead of 4 s).
  // Display values (an occupation, which hints were seen): their first frame after a restart.
  persist: { maxBytes: 1024, maxEntries: 4 },
})

/** The replica holds the signed-in account's own rows. */
const held = (userId: string) => replicaAccount().id === userId

/** One row's config. The replica holds the signed-in account's rows; any other id reads the table. */
export function readOwnSettings(userId: string, scope: Scope): Promise<Record<string, unknown>> {
  return held(userId) ? ownSettings.fetch(scope) : readRow(userId, scope)
}

function saved(userId: string, row: GuguSettingsRow): GuguSettingsRow {
  if (held(userId)) ownSettings.set([row.scope], row.config)
  return row
}

/** Reapply an edit to the latest row (core's versioned write), then keep the saved row. */
export async function updateOwnSettings(userId: string, scope: Scope, edit: (config: Record<string, unknown>) => Record<string, unknown>) {
  return saved(userId, await updateUserSettingsConfig(client, userId, scope, edit))
}

/** Edit one key of the latest row, then keep the saved row. */
export async function updateOwnSettingsKey(userId: string, scope: Scope, key: string, edit: (value: unknown) => unknown) {
  return saved(userId, await updateUserSettingsKey(client, userId, scope, key, edit))
}

/** One key family of the `user` row, parsed; a value `parse` rejects is an error (❌ "never set"). `userId` null = unknown. */
export function useOwnUserSetting<T>(userId: string | null, parse: (config: Record<string, unknown>) => T): Reading<T> {
  const row = useReplica(ownSettings, userId ? ['user'] : null)
  if (row.state !== 'value') return row
  try {
    return { ...row, value: parse(row.value) }
  } catch (error) {
    return { state: 'error', error: error as Error }
  }
}
