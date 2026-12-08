import { egress } from '@gugu/core/shared/egress'
import { PLATFORM_STANDALONE_SEARCH_ROUTE, platformStandaloneSearchGranted } from '@gugu/session-core/agents/plugins'
import { platformModelIdFromNativeOption } from '@gugu/session-core/acp/platform-model-address'
import type { SessionWebSearch } from '../mcp/gugu-web-search-tool'
import { getSessions } from '../session/main/core/sessions/getSessions'
import { claudePlatformSearchSession, credentialForRuntimeRequest } from './sessionpage-platform-model'
import { withinCredentialDeadline } from '../foundation/platform-credential/platform-credential-proxy'
import { anySignal } from '@gugu/core/shared/anySignal'
import { platformToolFailure } from './platform-tool-failure'

/** No retries: a search request is metered separately from inference. */
export function platformWebSearchForSession(sessionId: string): SessionWebSearch {
  return {
    available: () => {
      const held = claudePlatformSearchSession(sessionId)
      return platformStandaloneSearchGranted(held?.callableRoutes, held?.model)
    },
    run: async (query, requestSignal) => {
      const signal = anySignal([requestSignal, AbortSignal.timeout(60_000)])
      const selected = (await getSessions()).find(session => session.id === sessionId)?.model?.trim()
      let held = claudePlatformSearchSession(sessionId)
      const option = selected || held?.model
      const model = option ? platformModelIdFromNativeOption(option) ?? option : null
      if (!held || !platformStandaloneSearchGranted(held.callableRoutes, model)) {
        throw new Error('Web search is unavailable for the current platform model')
      }
      let token: string
      try {
        token = await withinCredentialDeadline(credentialForRuntimeRequest(sessionId))
      } catch {
        throw new Error('Web search could not obtain a valid platform credential; retry after restoring platform access')
      }
      // Renewal may replace the gateway or end the session while the credential is being obtained.
      held = claudePlatformSearchSession(sessionId)
      if (!held || !platformStandaloneSearchGranted(held.callableRoutes, model)) {
        throw new Error('Web search platform access is no longer available')
      }
      let response: Response
      try {
        response = await egress.fetch(`${held.relayUrl.replace(/\/$/, '')}${PLATFORM_STANDALONE_SEARCH_ROUTE}`, {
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
      return result.output
    },
  }
}
