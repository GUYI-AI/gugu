import type { SessionSummary } from '@gugu/session-core/acp'
import { getAcpRuntimeClient } from '@main/core/acp/controller'
import { readAcpSessionSummaries } from '@main/core/acp/session-summary-reader'

export async function exportEmdashRawAcpLog(sessionId: string): Promise<string> {
  const client = await getAcpRuntimeClient()
  const result = await client.exportRawAcpLog({ sessionId })
  if (!result.success) {
    throw new Error(`session-page raw ACP export failed: ${result.error.type}`)
  }
  return result.data
}

/**
 * Snapshot of the session runtime's live ACP sessions (conversationId + lifecycle + isGenerating, etc.).
 * Used by the host's delivery target for a liveness pre-check before injecting. Reads the same live-state
 * list the ACP agent-status bridge follows (agent-status-bridge.ts), taking a one-shot snapshot.
 */
export async function emdashSessionSummaries(): Promise<SessionSummary[]> {
  return Object.values(await readAcpSessionSummaries())
}
