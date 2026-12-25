/**
 * Which models a session may run on. One implementation per region (`@gugu/core/region`).
 */
import type { AgentModelSelection, ModelAccessProtocol } from './agentModelSelection';

/**
 * `platform`: must run on a platform model, or fail. `own`: the harness's own model was picked.
 * `agent-default`: nothing was picked for the session, the agent's setting decides.
 */
export type SessionRoute = 'platform' | 'own' | 'agent-default';

export type ModelRoute = {
  /** What a session's model choice means. */
  of(choice: { modelId: string } | null | undefined): SessionRoute;
  /** The selection a launch runs, given what the session or the agent says. */
  launchSelection(selection: AgentModelSelection, engineId: string, protocol: ModelAccessProtocol | null): AgentModelSelection;
  /** A chat start that resolved to these variables. Throws where running without a platform credential is not allowed. */
  requireCredential(env: Readonly<Record<string, string>>, fail: () => Error): void;
};
