import type {
  AccountRevisionSource,
} from '../accountRevisionRuntime'
import { parseRevisionPage } from '../accountRevisionRuntime'
import {
  subscribePrivateUserEventBus,
  unsubscribePrivateUserEventBus,
  type PrivateUserEventBusHandle,
} from '../realtimeChannel'
import { parseWakeHead } from '../chatProjection'
import { dataClient } from '../supabase'
import { noteBackendAnswer } from '@gugu/core/cloud/backendReachability'

/** The server's side of the revision source; `resnapshot` writes the local account, so its owner adds it. */
export function createSupabaseAccountRevisionSource(): Omit<AccountRevisionSource, 'resnapshot'> {
  return {
    async syncSince(cursor, limit, signal) {
      // 这一拉是「后端能不能用」的唯一读数(backendReachability);被中止的不算。
      const { data, error } = await dataClient
        .schema('chat')
        .rpc('sync_since', { p_after_revision: cursor, p_limit: limit })
        .abortSignal(signal)
        .then(answer => answer, (thrown: unknown) => ({ data: null, error: thrown }))
      if (!signal.aborted) noteBackendAnswer(!error)
      if (error) throw error
      return parseRevisionPage(data)
    },
    async head(signal) {
      // The own row only (RLS account_revision_heads_select_own); none yet ⇒ the account has no revision.
      // No library retry under it (@@@one-retry-layer, lib/supabase.ts): the drain's own backoff is the retry.
      const { data, error } = await dataClient
        .schema('chat')
        .from('account_revision_heads')
        .select('revision')
        .abortSignal(signal)
        .maybeSingle()
        .then(answer => answer, (thrown: unknown) => ({ data: null, error: thrown }))
      if (!signal.aborted) noteBackendAnswer(!error)
      if (error) throw error
      const revision = (data as { revision?: unknown } | null)?.revision ?? 0
      if (!/^(0|[1-9]\d*)$/.test(String(revision))) throw new Error('account revision head is malformed')
      return String(revision)
    },
    subscribeWake(accountId, onWake, onSubscribed) {
      const handle: PrivateUserEventBusHandle = subscribePrivateUserEventBus(
        accountId,
        'im_revision_advanced',
        // 广播 payload 就是 `{revision: <head>}`(publish_user_revision)。从前这里把它扔了,
        // 于是每条通知都要花一次往返去重新发现 head;现在把它交给 runtime 判是否已被涵盖。
        (payload) => onWake(parseWakeHead(payload)),
        { onSubscribed },
      )
      // 广播之外,这个频道重新立住时由账号作用域(accountStartBeat)清零退避再拉一次,这里只管广播。
      return () => unsubscribePrivateUserEventBus(handle)
    },
  }
}
