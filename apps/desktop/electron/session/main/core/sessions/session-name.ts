import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { listAgents, onAgentsSaved, type LocalAgentRecord } from '@gugu/core/local/state/agents';
import { agentMayBelongTo, agentOwnerUserId } from '@gugu/core/local/state/agentOwner';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { log } from '@main/lib/logger';
import { sessions } from '@main/db/schema';
import { SESSIONPAGE_SESSION_CACHE_KEY } from '../sessionpage/sessionpage-session-agent';

/**
 * A task has one name: its agent identity's name. Until the session is bound to an identity that name
 * lives in the session's pending-bind record (`config.agentDisplayName`), written at creation, so every
 * session has a name from its first row and provisioning only ever binds the name the session carries.
 * Binding clears the record (renameSession.ts); unbinding writes the identity's last name back.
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
    if (previous?.name !== entry.name) changes.push({ sessionId, previous, next: entry });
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

/** Boot says once, loudly, which sessions this home cannot name and so leaves out of every list (@@@session-outside-home,
 * session-row-readers.ts `listedSessionRows`). */
export async function reportSessionsOutsideHome(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const rows = await db.select({ id: sessions.id, config: sessions.config }).from(sessions);
  const outside = rows.filter((row) => knownSessionName(row) === undefined).map((row) => row.id);
  if (outside.length) log.error(`${outside.length} session(s) have no name in this Gugu home and are left out of every list`, { guguHome: resolveGuguHome(env), sessionIds: outside });
  return outside;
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

/** The one name of a session, decided by its state: bound to an identity → that identity's name; otherwise its pending-bind record. */
export function knownSessionName(row: NamedRow): string | undefined {
  return boundSessionName(row.id)?.name ?? (row.config?.agentDisplayName?.trim() || undefined);
}

/** {@link knownTaskName}, where a session without one is a defect at its creating entry. */
export function sessionName(row: NamedRow): string {
  const name = knownSessionName(row);
  if (!name) throw new SessionOutsideHomeError(row.id);
  return name;
}

/**
 * @@@session-outside-home - A session this Gugu home cannot name. A session that was never bound carries the name it
 * was created with, so one with no name here is bound to an agent identity whose roster record is not in this home
 * (another GUGU_HOME, or a record removed by another process). It is in no list, a read of it by id is refused with
 * this, and nothing starts or delivers to it here: starting it would provision a second identity for an agent that
 * exists. Stop still stops it (its result carries no name).
 * Its message leads with the code: an agent's tool error carries only the message (register-gugu-tool.mjs).
 */
export class SessionOutsideHomeError extends Error {
  readonly code = 'session_outside_home';
  constructor(readonly sessionId: string) {
    super(`session_outside_home: Session ${sessionId} has no name in this Gugu home (${resolveGuguHome()}): its agent identity is in another Gugu home, so it is not read, started or delivered to here`);
    this.name = 'SessionOutsideHomeError';
  }
}

/** The one check before a session is started or delivered to: refused, with nothing queued or provisioned, when this home cannot name it. */
export function assertSessionInHome(sessionId: string): void {
  const row = db.select({ id: sessions.id, config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (row) sessionName(row);
}
