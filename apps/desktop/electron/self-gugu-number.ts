import type { RuntimeAuthProvider } from '@gugu/core'
import type { resolveGuguIds } from '@gugu/core/local/agent/deviceCommandRuntime'

export async function lookupOwnGuguNumber(
  userId: string,
  readAuth: RuntimeAuthProvider['getAuth'],
  resolveIdentity: typeof resolveGuguIds,
): Promise<number | null> {
  const auth = await readAuth()
  if (auth?.userId !== userId) throw new Error('the account changed while its 咕咕号 was looked up')
  const identity = (await resolveIdentity([userId], auth.accessToken)).get(userId)
  if (!identity) throw new Error(`no identity row for ${userId}`)
  return identity.guguNumber
}

export const SELF_GUGU_NUMBER_RETRY_MS = 60_000
/** Reads the delivery identity for `operator.guguNumber` on demand. Pending is `undefined`.
 * Failures return `null` and retry on the first read after a minute. */
export function createSelfGuguNumber(deps: {
  userId: () => string | null
  lookup: (userId: string) => Promise<number | null>
  changed: () => void
  failed: (error: unknown) => void
  now?: () => number
}): () => number | null | undefined {
  const now = deps.now ?? Date.now
  let known: { userId: string; guguNumber: number | null } | null = null
  let failure: { userId: string; at: number } | null = null
  let pending: string | null = null
  return () => {
    const userId = deps.userId()
    if (!userId) return undefined
    if (known?.userId === userId) return known.guguNumber
    const failedHere = failure?.userId === userId ? failure : null
    if (pending !== userId && !(failedHere && now() - failedHere.at < SELF_GUGU_NUMBER_RETRY_MS)) {
      pending = userId
      deps.lookup(userId).then(
        (guguNumber) => {
          if (deps.userId() !== userId) return
          known = { userId, guguNumber }
          failure = null
          deps.changed()
        },
        (error: unknown) => {
          failure = { userId, at: now() }
          deps.failed(error)
          if (!failedHere) deps.changed()
        },
      ).finally(() => { if (pending === userId) pending = null })
    }
    return failedHere ? null : undefined
  }
}
