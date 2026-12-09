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
