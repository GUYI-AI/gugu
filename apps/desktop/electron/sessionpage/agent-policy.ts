import type { RuntimeAuthProvider } from '@gugu/core'
import type { EditionAccount } from '@gugu/edition-api/contract/main'
import { edition } from '@gugu/edition/main'
import { installAgentPolicy } from '../../edition-api/lib/agentPolicy'
import { accountProcessModeOn } from '../../shared/account-process-mode'
import { signedInAuth } from '../foundation/account'
import { createLogger } from '../lib/logger'
import { subscribeDesktopOwnerBroadcast } from '../owned-agent-changes'
import { supabase } from '../supabase'

const log = createLogger('agent-policy')

/** Starts follow the edition's rules, which it keeps for the signed-in account. `follow`: each time the lease is renewed. */
export function installAgentRules(desktopAuthProvider: () => RuntimeAuthProvider): { follow: () => void } {
  const rules = edition.agentPolicy
  installAgentPolicy(rules)
  // The window of account processes hosts no session (shared/account-process-mode.ts): its account's process follows.
  if (!rules || accountProcessModeOn()) return { follow: () => {} }
  const account: EditionAccount = {
    auth: async () => signedInAuth(await desktopAuthProvider().getAuth()),
    listen(topic, event, on) {
      const subscribed = subscribeDesktopOwnerBroadcast({ supabase, warn: (message) => log.warn({}, message), topic, event,
        said: 'Agent rules', onChanged: (heard) => heard ? on.heard() : on.joined(), onLost: on.lost })
      subscribed.catch((error: unknown) => log.warn({ err: error }, 'agent rules: could not listen for their changes'))
      return () => { void subscribed.then((stop) => stop(), () => {}) }
    },
  }
  const follow = () => rules.follow(account)
  follow()
  return { follow }
}
