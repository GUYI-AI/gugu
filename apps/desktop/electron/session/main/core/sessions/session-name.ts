import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { listAgents, onAgentsSaved, type LocalAgentRecord } from '@gugu/core/local/state/agents';
import { agentMayBelongTo, agentOwnerUserId } from '@gugu/core/local/state/agentOwner';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { SESSIONPAGE_SESSION_CACHE_KEY } from '../sessionpage/sessionpage-session-agent';

/**
 * A task has one name: its agent identity's name once bound, held on the roster (agents.json in GUGU_HOME). The session
 * row keeps a copy with the identity's id (`config.agentDisplayName`, `config.agentUserId`), written at creation and by
 * every change (renameSession.ts), so a row whose identity is in another Gugu home still has its name.
 */
interface SessionNamer {
  /**
   * The engine default (`<engine label> <serial>`), numbered and reserved by the identity host past
   * every bound identity and `taken` (the names this host's sessions already carry).
   */
  defaultName(provider: AgentProviderId, taken: readonly string[]): Promise<string>;
  /**
   * Rename a bound session's identity: written on the roster first (pending until published), then
   * published to the cloud identity. A failed publish keeps the local name pending; it never throws
   * for being offline.
   */
  renameBound(sessionId: string, agentUserId: string, name: string, source: 'manual' | 'auto'): Promise<void>;
}

let namer: SessionNamer | null = null;

export function setSessionNamer(next: SessionNamer | null): void {
  namer = next;
}

export function sessionNamer(): SessionNamer {
  if (!namer) throw new Error('No task namer is installed on this host');
  return namer;
}

export async function sessionNameFor(provider: AgentProviderId, chosen?: string | null): Promise<string> {
  const name = chosen?.trim();
  if (name) return name;
  const taken = (await db.select({ config: sessions.config }).from(sessions))
    .map((row) => row.config?.agentDisplayName?.trim() ?? '')
    .filter(Boolean);
  const fallback = (await sessionNamer().defaultName(provider, taken)).trim();
  if (!fallback) throw new Error(`Task namer returned an empty default name for ${provider}`);
  return fallback;
}

/**
 * A bound session's name is its identity's name, held locally on the roster record (agents.json) —
 * `cache.name_pending` marks a local name not yet published to the cloud identity. This index is a
 * projection of the whole roster, rebuilt on every roster write; it stores nothing. A task keeps its
 * identity's name whoever is signed in, or nobody; the account only scopes the runtime sweeps
 * (publishing pending names here). Should a roster still hold two accounts' identities for one session
 * (data shared before each account got its own session data), the signed-in account's names it.
 */
type BoundSessionName = { agentUserId: string; name: string; pending: boolean; ownerUserId: string };

let owner: string | null = null;
let loaded = false;
let bound = new Map<string, BoundSessionName>();
let saves = 0;

function project(agents: readonly LocalAgentRecord[]): Map<string, BoundSessionName> {
  const next = new Map<string, BoundSessionName>();
  for (const agent of agents) {
    const sessionId = agent.cache?.[SESSIONPAGE_SESSION_CACHE_KEY];
    if (typeof sessionId !== 'string' || !sessionId || !agent.gugu_user_id || !agent.name.trim()) continue;
    const ownerUserId = agentOwnerUserId(agent);
    if (owner && next.get(sessionId)?.ownerUserId === owner && ownerUserId !== owner) continue;
    next.set(sessionId, { agentUserId: agent.gugu_user_id, name: agent.name.trim(), pending: agent.cache?.name_pending === true, ownerUserId });
  }
  return next;
}

type SessionNameChange = { sessionId: string; previous?: BoundSessionName; next?: BoundSessionName };
type SessionNamesChangedListener = (changes: readonly SessionNameChange[]) => void;
const changedListeners = new Set<SessionNamesChangedListener>();

/** One event for every change of a bound session's name, including binding and unbinding. */
export function onSessionNamesChanged(listener: SessionNamesChangedListener): () => void {
  changedListeners.add(listener);
  return () => { changedListeners.delete(listener); };
}

function replace(next: Map<string, BoundSessionName>): void {
  const changes: SessionNameChange[] = [];
  for (const [sessionId, entry] of next) {
    const previous = bound.get(sessionId);
    if (previous?.name !== entry.name || previous.agentUserId !== entry.agentUserId) changes.push({ sessionId, previous, next: entry });
  }
  for (const [sessionId, previous] of bound) if (!next.has(sessionId)) changes.push({ sessionId, previous });
  bound = next;
  if (changes.length) for (const listener of changedListeners) listener(changes);
}

onAgentsSaved((agents) => { saves += 1; if (loaded) replace(project(agents)); });

async function reproject(env: NodeJS.ProcessEnv): Promise<void> {
  const before = saves;
  const agents = await listAgents(env);
  // A roster save during the read already projected a newer roster.
  if (saves === before) replace(project(agents));
}

/**
 * Boot projects the roster once the session database is up and before any reader of a name (names change
 * rows and are announced), whether or not anyone is signed in; from then on every roster write re-projects.
 */
export async function loadSessionNames(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  loaded = true;
  await reproject(env);
}

/** The host says who is signed in (sign-in, sign-out, account switch): it picks between two accounts' bindings of one task. */
export async function setSessionNameOwner(ownerUserId: string | null, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  owner = ownerUserId;
  if (loaded) await reproject(env);
}

export function boundSessionName(sessionId: string): BoundSessionName | undefined {
  return bound.get(sessionId);
}

/** Whether a name of the signed-in account is still waiting to be published (cheap, synchronous). */
export function hasPendingSessionNames(): boolean {
  if (!owner) return false;
  for (const entry of bound.values()) if (entry.pending && agentMayBelongTo({ ownerId: entry.ownerUserId }, owner)) return true;
  return false;
}

type NamedRow = { id: string; config?: { agentDisplayName?: string } | null };

/** The one name of a session: its identity's while the roster here has it, otherwise the row's. */
export function knownSessionName(row: NamedRow): string | undefined {
  return boundSessionName(row.id)?.name ?? (row.config?.agentDisplayName?.trim() || undefined);
}

/** {@link knownSessionName} to show: a row without one (see `agentDisplayName`, session-config.ts) goes by its id. */
export function sessionName(row: NamedRow): string {
  return knownSessionName(row) ?? `Session ${row.id.slice(0, 8)}`;
}
