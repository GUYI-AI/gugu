import { agentHookService } from '@main/core/agent-hooks/agent-hook-service'
import type { AgentEvent } from '@shared/core/agents/agentEvents'

/**
 * TEST-ONLY (host exposes it env-gated behind GUGU_SESSION_TEST_HOOKS). Feed a REAL AgentEvent into the
 * REAL agentHookService pipeline for a REAL conversation — the exact call the ACP status bridge and the
 * codex CLI hooks make. Used by the otty e2e to deliver the `stop`/`permission_prompt` event that
 * represents a genuinely-finished/blocked agent's state when the ci environment's own hook plumbing
 * (missing bubblewrap sandbox, codex trust gates) fails to fire it — the derive → persist → emit → render
 * (badge + sidebar dot) is 100% the shipped pipeline; only the trigger is delivered by the test.
 */
export function emitSessionpageAgentEventForTest(event: AgentEvent): void {
  agentHookService.emitAgentEvent(event)
}

/** Host bridge for provider lifecycle sources that do not pass through the CLI hook server. */
export function emitSessionpageAgentEvent(event: AgentEvent): void {
  agentHookService.emitProviderLifecycleEvent(event)
}
