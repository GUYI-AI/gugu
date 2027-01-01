import type { RuntimeAuthProvider } from '@gugu/core'
import type { MainEdition } from '../contract/main'

let ask: (() => Promise<boolean>) | undefined

/** Installed by the account host, beside the agent rules. */
export function installLocationPolicy(provider: () => RuntimeAuthProvider | null, load: MainEdition['locationAllowed']) {
  ask = load && (async () => {
    const auth = await provider()?.getAuth()
    return auth ? load(auth) : true
  })
}
/** Asked each time, right before a location is read. An answer that cannot be had is a refusal. */
export async function locationAllowed(): Promise<boolean> {
  if (!ask) return true
  try { return await ask() === true } catch { return false }
}
