import type { EditionAccount } from '@gugu/edition-api/contract/main'
import { edition } from '@gugu/edition/main'
import { installAgentPolicy } from '../../edition-api/lib/agentPolicy'
import { signedInAuth } from '../foundation/account'
import { createLogger } from '../lib/logger'
import { subscribeDesktopOwnerBroadcast } from '../owned-agent-changes'
import type { ServerAuthProvider } from '../server/server-auth'
import { supabase } from '../supabase'

const log = createLogger('agent-policy')

/** Starts follow the edition's rules, which it keeps for the signed-in account. `follow`: each time the lease is renewed. */
export function installAgentRules(serverAuth: ServerAuthProvider | null): { follow: () => void } {
  const rules = edition.agentPolicy
  installAgentPolicy(rules)
  // Only a server hosts sessions, and it holds its sign-in: the window of account processes has none to follow.
  if (!rules || !serverAuth) return { follow: () => {} }
  const account: EditionAccount = {
    signedIn: serverAuth.heldSignIn,
    auth: async () => signedInAuth(await serverAuth.getAuth()),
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
