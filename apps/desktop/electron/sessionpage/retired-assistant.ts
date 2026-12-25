import { makeIdentityClient } from '../supabase';
import { ASSISTANT_BINDING_ARGS, ASSISTANT_BINDING_RPC, pickAssistant } from '@gugu/core/shared/retiredAssistant';
import { SESSIONPAGE_SESSION_CACHE_KEY } from '@main/core/sessionpage/sessionpage-session-agent';

const BINDING_READ_TIMEOUT_MS = 2_000;
const BINDING_CACHE_TTL_MS = 60_000;

/**
 * gugu-dev#1708 The retired personal assistant, as the main process meets it: its runtime is never started, deliveries to
 * it are dropped, and its old local sessions are cleaned up. It is the agent the owner's assistant App is bound to — never
 * a display name or a directory-name guess.
 */
async function boundAssistantId(auth: { accessToken: string }): Promise<string | null> {
  const client = makeIdentityClient(auth.accessToken);
  const { data, error } = await client.rpc(ASSISTANT_BINDING_RPC, ASSISTANT_BINDING_ARGS).abortSignal(AbortSignal.timeout(BINDING_READ_TIMEOUT_MS));
  if (error) throw new Error('ASSISTANT_ROLE_UNAVAILABLE');
  try { return pickAssistant(data)?.agentId ?? null; } catch { throw new Error('ASSISTANT_ROLE_UNAVAILABLE'); }
}

/**
 * Whether this agent is the retired assistant, for every delivery and every session start: one binding read per account a
 * minute, shared by every caller while it is in flight (a failed read is not kept). @@@one-binding-read A start used to read
 * the binding afresh each time: an @all woke a dozen sessions on one host at once, the dozen reads queued behind each
 * other past the 2 s deadline and every start failed ASSISTANT_ROLE_UNAVAILABLE (12-19).
 */
let retired: { userId: string; until: number; id: Promise<string | null> } | null = null
export async function isRetiredAssistant(auth: { userId: string; accessToken: string }, agentId: string): Promise<boolean> {
  if (!retired || retired.userId !== auth.userId || retired.until <= Date.now()) {
    const id = boundAssistantId(auth)
    const entry = { userId: auth.userId, until: Date.now() + BINDING_CACHE_TTL_MS, id }
    retired = entry
    id.catch(() => { if (retired === entry) retired = null })
  }
  return (await retired.id) === agentId
}

/** Resolve restored local bindings by the same binding, including directories outside app-owned paths. */
export async function retiredAssistantSessionBindings(
  auth: { userId: string; accessToken: string },
  roster: readonly { gugu_user_id?: string | null; cache?: Record<string, unknown> | null }[],
): Promise<{ assistantId: string; sessionId: string }[]> {
  const bound = await boundAssistantId(auth);
  const ids = new Set(bound ? [bound] : []);
  const found = new Set<string>();
  return roster.flatMap(record => {
    const id = record.gugu_user_id, sessionId = record.cache?.[SESSIONPAGE_SESSION_CACHE_KEY];
    if (!id || !ids.has(id) || typeof sessionId !== 'string' || !sessionId) return [];
    if (found.has(id)) throw new Error('ASSISTANT_BINDING_AMBIGUOUS');
    found.add(id);
    return [{ assistantId: id, sessionId }];
  });
}
