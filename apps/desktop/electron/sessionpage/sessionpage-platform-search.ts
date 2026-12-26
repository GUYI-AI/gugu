import { egress } from '@gugu/core/shared/egress'
import { PLATFORM_STANDALONE_SEARCH_ROUTE } from '@gugu/session-core/agents/plugins'
import type { SessionWebSearchSource } from '../mcp/gugu-web-search-tool'
import { anySignal } from '@gugu/core/shared/anySignal'
import { onAccountToolsTicket } from './account-tools-call'
import { accountToolsAvailable, accountToolsTicket } from './account-tools-ticket'
import { platformToolFailure } from './platform-tool-failure'

/**
 * web_search on the account tools ticket (gugu-dev#2548): one rule for every session on any harness, the account's
 * search model (the service names it on the ticket). No retries: a search request is metered separately from inference.
 */
export function platformWebSearchForSession(sessionId: string): SessionWebSearchSource {
  return {
    available: accountToolsAvailable,
    run: async (query, authenticate, requestSignal) => {
      const signal = anySignal([requestSignal, AbortSignal.timeout(60_000)])
      const auth = await authenticate(signal)
      const ticket = await accountToolsTicket(auth, signal)
      const search = ticket.search
      if (!search || !ticket.callableRoutes[PLATFORM_STANDALONE_SEARCH_ROUTE]?.includes(search.model)) {
        throw platformToolFailure('This account has no web search model.', 'not-charged', 'Web search is not available to this account.')
      }
      if (ticket.spendBlocked) throw new Error(ticket.spendBlocked)
      const model = search.model
      const response = await onAccountToolsTicket(auth, ticket, signal, async ({ token, relayUrl }) => {
        try {
          return await egress.fetch(`${relayUrl.replace(/\/$/, '')}${PLATFORM_STANDALONE_SEARCH_ROUTE}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: sessionId, model, commands: { search_query: [{ q: query }] } }),
            signal,
            redirect: 'error',
          })
        } catch {
          throw signal.aborted
            ? platformToolFailure('The web search was cancelled or timed out.', 'may-be-charged', 'Try again.')
            : platformToolFailure('The web search service could not be reached.', 'not-charged', 'Try again in a moment.')
        }
      })
      if (!response.ok) {
        // Never echo arbitrary gateway bodies: they may contain credentials or private upstream details.
        const reason = response.status === 401 || response.status === 403 ? 'platform access was rejected'
          : response.status === 429 ? 'quota or rate limit was reached' : 'the gateway rejected the search request'
        await response.body?.cancel()
        throw platformToolFailure(`The web search was refused (HTTP ${response.status}): ${reason}.`, 'not-charged',
          response.status === 429 ? 'Wait a while before searching again.' : 'Try again in a moment.')
      }
      let result: unknown
      try { result = await response.json() } catch {
        throw signal.aborted
          ? platformToolFailure('The web search was cancelled or timed out.', 'may-be-charged', 'Try again.')
          : platformToolFailure('The web search service answered with an unreadable result.', 'may-be-charged', 'Try again.')
      }
      if (!result || typeof result !== 'object' || !('output' in result) || typeof result.output !== 'string') {
        throw platformToolFailure('The web search service answered without any results text.', 'may-be-charged', 'Try again.')
      }
      return JSON.stringify({ model, price_cny: search.price_cny, results: result.output })
    },
  }
}
