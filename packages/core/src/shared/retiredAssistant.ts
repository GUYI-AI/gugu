/**
 * The retired personal assistant (gugu-dev#1708): which of an account's agents it was. It is whichever agent the
 * `gugu-assistant` App is bound to (`identity.my_app_agent`); accounts that never had one read none. Every compat path —
 * the start refusal, the retired note, hiding its sessions — asks this one reading.
 */
export const ASSISTANT_APP_ID = 'gugu-assistant';
/** `identity.my_app_agent` with these args: the caller's live agent bound to the assistant App, and the device it lives on. */
export const ASSISTANT_BINDING_RPC = 'my_app_agent';
export const ASSISTANT_BINDING_ARGS = { p_app_id: ASSISTANT_APP_ID } as const;
export type AssistantPick = { agentId: string; deviceId: string };

/** The rows `my_app_agent` returns (none or one) as the assistant; anything else is not a reading. */
export function pickAssistant(rows: unknown): AssistantPick | null {
  if (!Array.isArray(rows) || rows.length > 1) throw new Error('Could not verify the personal assistant identity');
  if (rows.length === 0) return null;
  const row: unknown = rows[0];
  if (!row || typeof row !== 'object') throw new Error('Could not verify the personal assistant identity');
  const { agent_user_id, device_id } = row as { agent_user_id?: unknown; device_id?: unknown };
  if (typeof agent_user_id !== 'string' || !agent_user_id.trim() || typeof device_id !== 'string' || !device_id.trim()) throw new Error('Could not verify the personal assistant identity');
  return { agentId: agent_user_id, deviceId: device_id };
}

/** The retired assistant's id as the shell recognised it: `undefined` = not known yet, null = this account has none. */
export function retiredAssistantIdOf(shell: { retiredAssistantState: 'found' | 'loading' | 'none' | 'unreadable'; retiredAssistant: { id: string } | null } | null): string | null | undefined {
  if (shell?.retiredAssistantState === 'none') return null;
  if (shell?.retiredAssistantState === 'found' && shell.retiredAssistant) return shell.retiredAssistant.id;
  return undefined;
}

/** Recognised by identity, ❌ by name. */
export function isRetiredAssistantAgent(agentId: string | null | undefined, assistantId: string | null | undefined): boolean {
  return !!assistantId && agentId === assistantId;
}

export function isRetiredAssistantSession(summary: { agent?: { userId?: string | null } | null }, assistantId: string | null | undefined): boolean {
  return isRetiredAssistantAgent(summary.agent?.userId, assistantId);
}

/** Whether it spawned this session: its own session is on the session's parent chain. */
export function launchedByRetiredAssistant(
  sessionId: string,
  parentOf: (id: string) => string | null,
  isAssistantOwn: (id: string) => boolean,
): boolean {
  const visited = new Set<string>();
  let cursor = parentOf(sessionId);
  while (cursor && !visited.has(cursor)) {
    if (isAssistantOwn(cursor)) return true;
    visited.add(cursor);
    cursor = parentOf(cursor);
  }
  return false;
}
