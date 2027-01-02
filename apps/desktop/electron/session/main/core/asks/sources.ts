import type { AskSource } from '@gugu/session-core/session-record/contract';
import type { AgentWaitKind } from '@gugu/core/shared/agentStatus';
import { INSTALL_CONSENT_HUMAN_WINDOW_MS } from '@shared/extensions/host-actions';
export type AskSourceSpec = { waitKind: AgentWaitKind; raisedBy: 'runtime' | 'host'; timeoutMs?: number };
export const ASK_SOURCE_SPEC = {
  'harness-permission': { waitKind: 'approval', raisedBy: 'runtime' },
  'harness-question': { waitKind: 'question', raisedBy: 'runtime' },
  'agent-question': { waitKind: 'question', raisedBy: 'host' },
  // An agent's ACP question form, its turn waiting (`acp/agent-form-ask.ts`).
  'harness-form': { waitKind: 'question', raisedBy: 'host' },
  'app-install': { waitKind: 'approval', raisedBy: 'host', timeoutMs: INSTALL_CONSENT_HUMAN_WINDOW_MS },
  // Asked inside the agent's device_call: the same human window, inside the harness's tool-call limit.
  'device-capability': { waitKind: 'approval', raisedBy: 'host', timeoutMs: INSTALL_CONSENT_HUMAN_WINDOW_MS },
  // A program in a sandboxed session holds its connection meanwhile (`acp/sandbox-host-ask.ts`).
  'sandbox-host': { waitKind: 'approval', raisedBy: 'host', timeoutMs: INSTALL_CONSENT_HUMAN_WINDOW_MS },
  // A password request (password-vault/beta-messages.ts): the vault's own deadline ends it, with its outcome.
  'password': { waitKind: 'approval', raisedBy: 'host' },
} as const satisfies Record<AskSource, AskSourceSpec>;

/** Archived records may name a source removed in a later release. */
export function askSourceSpec(source: string): AskSourceSpec | undefined {
  return Object.hasOwn(ASK_SOURCE_SPEC, source) ? ASK_SOURCE_SPEC[source as AskSource] : undefined;
}
