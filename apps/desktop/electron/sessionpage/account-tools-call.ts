import type { RuntimeAuth } from '@gugu/core'
import { replaceAccountToolsTicket, type AccountToolsTicket } from './account-tools-ticket'

/**
 * One gateway call on the account tools ticket. A 401 is the gateway refusing the token before it serves or charges
 * anything, so the call is sent again, once, on the ticket that replaces it. `send` says its own network failures.
 */
export async function onAccountToolsTicket(
  auth: RuntimeAuth, ticket: AccountToolsTicket, signal: AbortSignal, send: (ticket: AccountToolsTicket) => Promise<Response>,
): Promise<Response> {
  const response = await send(ticket)
  if (response.status !== 401) return response
  await response.body?.cancel()
  const next = await replaceAccountToolsTicket(auth, ticket, signal)
  if (next.spendBlocked) throw new Error(next.spendBlocked)
  return send(next)
}
