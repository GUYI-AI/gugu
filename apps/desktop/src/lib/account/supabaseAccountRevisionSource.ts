import type {
  AccountRevisionSource,
} from '../accountRevisionRuntime'
import { parseRevisionPage } from '../accountRevisionRuntime'
import { listenAccount } from '../connection'
import { parseWakeHead } from '../chatProjection'
import { dataClient } from '../supabase'

/** The server's side of the revision source; `resnapshot` writes the local account, so its owner adds it. */
export function createSupabaseAccountRevisionSource(): Omit<AccountRevisionSource, 'resnapshot'> {
  return {
    async syncSince(cursor, limit, signal) {
      const { data, error } = await dataClient
        .schema('chat')
        .rpc('sync_since', { p_after_revision: cursor, p_limit: limit })
        .abortSignal(signal)
        .then(answer => answer, (thrown: unknown) => ({ data: null, error: thrown }))
      if (error) throw error
      return parseRevisionPage(data)
    },
    async head(signal) {
      // The own row only (RLS account_revision_heads_select_own); none yet ⇒ the account has no revision.
      const { data, error } = await dataClient
        .schema('chat')
        .from('account_revision_heads')
        .select('revision')
        .abortSignal(signal)
        .maybeSingle()
        .then(answer => answer, (thrown: unknown) => ({ data: null, error: thrown }))
      if (error) throw error
      const revision = (data as { revision?: unknown } | null)?.revision ?? 0
      if (!/^(0|[1-9]\d*)$/.test(String(revision))) throw new Error('account revision head is malformed')
      return String(revision)
    },
    subscribeWake(accountId, onWake, onSubscribed) {
      // 广播 payload 就是 `{revision: <head>}`(publish_user_revision):交给 runtime 判是否已被涵盖,不必再问一次 head。
      return listenAccount(accountId, 'im_revision_advanced', payload => onWake(parseWakeHead(payload)), () => onSubscribed())
    },
  }
}
