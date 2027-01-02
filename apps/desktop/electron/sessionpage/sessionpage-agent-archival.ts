import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { archiveAgents, listAgents, restoreArchivedAgents, type LocalAgentRecord } from '@gugu/core'
import { atomicWriteText, oneWriterAtATime, resolveGuguHome } from '@gugu/core/local/state/paths'
import { agentSessionArchivalRevision, agentSessionArchiveIntervals, syncAgentSessionArchival, type AgentSessionArchivalOperation } from '@gugu/core/cloud/sessionArchival'
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import type { SessionArchivalState, SessionArchiveInterval } from '@gugu/core/shared/sessionArchival'
import { OWNER_CACHE_KEY, SESSION_CACHE_KEY } from './emdash-agent-provisioning'
import { cacheString } from './roster-cache'
import { createLogger } from '../lib/logger'
import { homePath } from '@gugu/core/local/state/localData'

interface SyncedAgent {
  ownerUserId: string
  archivedAt?: string | null
  /** Closed interval stamps differ from the same interval's earlier open stamp. */
  intervals: Record<string, string | null>
  pending?: AgentSessionArchivalOperation & { localRevision?: number }
}
interface SyncStore { version: 1; agents: Record<string, SyncedAgent> }
interface Refusal { state: SessionArchivalState; message: string }

function changedIntervals(local: SessionArchivalState, synced: SyncedAgent) {
  const changed = local.intervals.filter((interval) => !Object.hasOwn(synced.intervals, interval.id) || synced.intervals[interval.id] !== interval.restoredAt)
  const open = changed.filter((interval) => interval.restoredAt === null)
  if (open.length > 1) throw new Error('Session archival journal has multiple open intervals')
  return [...changed.filter((interval) => interval.restoredAt !== null).slice(0, 256 - open.length), ...open]
}

export interface SessionpageArchivalSyncDeps {
  getAuth: () => Promise<{ userId: string; accessToken: string } | null>
  resolveDeviceId: () => Promise<string | null>
  inventory: () => Promise<{ archival: SessionArchivalState[] }>
  subscribe: (listener: (reason?: string, sessionId?: string) => void) => () => void
  retryDetachedArchives?: () => Promise<void>
  rejectOfflineRestore?: (state: SessionArchivalState, message: string) => Promise<void>
  liveState?: (sessionId: string) => SessionArchivalState | null
  env?: NodeJS.ProcessEnv
  bindings?: () => Promise<Array<{ agentUserId: string; ownerUserId: string; sessionId: string }>>
  readRevision?: typeof agentSessionArchivalRevision
  synchronize?: typeof syncAgentSessionArchival
  projectRoster?: typeof projectArchivalOntoRoster
  /** Archive or restore a session here as the cloud says it was elsewhere; the cloud is not written back. */
  adoptCloud: (sessionId: string, interval: SessionArchiveInterval) => Promise<void>
  readIntervals?: typeof agentSessionArchiveIntervals
}

function boundSessionId(agent: LocalAgentRecord): string {
  return cacheString(agent.cache, SESSION_CACHE_KEY)
}

/**
 * The session's archival is the one fact; the roster row's status is its local projection. An archived session's
 * roster row is archived, so every roster reader that skips archived rows (presence reconcile, activity publish,
 * boot routing) leaves it alone; its task keeps its identity's name. Restore returns it to idle. Only sessions that have ever been archived
 * (revision > 0) and rows bound to an owner are touched: rows archived for another reason keep their status.
 */
export async function projectArchivalOntoRoster(archival: readonly SessionArchivalState[], env: NodeJS.ProcessEnv): Promise<void> {
  const archived = new Set(archival.filter((state) => state.revision > 0 && state.archivedAt !== null).map((state) => state.sessionId))
  const restored = new Set(archival.filter((state) => state.revision > 0 && state.archivedAt === null).map((state) => state.sessionId))
  const owned = (agent: LocalAgentRecord) => Boolean(agent.gugu_user_id && cacheString(agent.cache, OWNER_CACHE_KEY))
  if (archived.size) await archiveAgents((agent) => owned(agent) && archived.has(boundSessionId(agent)), env)
  if (restored.size) await restoreArchivedAgents((agent) => owned(agent) && restored.has(boundSessionId(agent)), env)
}

/**
 * A restore can be refused before the local click commits. When offline the outbox
 * retries the same operation and device timestamps. Only a live click asks for database time.
 */
export class SessionpageAgentArchivalSync {
  private readonly path: string
  private store: SyncStore | undefined
  private running: Promise<void> | undefined
  private again = false
  // Set at start: what was archived elsewhere while this host was off is not announced again.
  private adopting = true
  private readonly clicks = new Set<SessionArchivalState>()

  constructor(private readonly deps: SessionpageArchivalSyncDeps) {
    this.path = homePath(resolveGuguHome(deps.env ?? process.env), 'taskpage-agent-archival-sync.json')
  }

  // This is the existing outbox's acknowledgement, sampled before the inbox fetch.
  confirmedRevision(agentId: string, local: SessionArchivalState): number {
    const ack = this.store?.agents[agentId]
    return ack && ack.archivedAt === local.archivedAt && local.intervals.every(i =>
      Object.hasOwn(ack.intervals, i.id) && ack.intervals[i.id] === i.restoredAt) ? local.revision : -1
  }

  async flush(click?: SessionArchivalState): Promise<void> {
    if (click) this.clicks.add(click)
    try { await this.run() } finally { if (click) this.clicks.delete(click) }
  }

  /** Submit just this proposed restore, without making it visible to the roster or delivery.
   * Hold the outbox through the local commit so a timer never reopens the just-closed interval. */
  restoreRetained(next: SessionArchivalState, commit: () => Promise<void>): Promise<void> {
    return oneWriterAtATime(this.path, async () => {
      const refused: Refusal[] = []
      try { await this.pushStates(refused, next) } catch (error) {
        // Keep the durable operation for a lost answer. A transient failure still permits offline use.
        createLogger('sessionpage/archival').warn({ err: error }, 'restore synchronization deferred')
      }
      if (refused.length) throw new Error(refused[0]!.message)
      await commit()
      // An archive click waiting for the queue must not reopen the interval this restore just closed.
      for (const click of this.clicks) if (click.sessionId === next.sessionId && click.revision < next.revision) this.clicks.delete(click)
    })
  }

  /** One of my agents changed in the cloud (the same news that brings a rename): take what was done to it elsewhere. */
  async adopt(): Promise<void> {
    this.adopting = true
    await this.run()
  }

  private run(): Promise<void> {
    this.again = true
    if (this.running) return this.running
    const run = async () => {
      while (this.again) {
        this.again = false
        try { await this.synchronize() } catch (error) { if (!this.again) throw error }
      }
    }
    this.running = run().finally(() => { this.running = undefined })
    return this.running
  }

  private async load(): Promise<SyncStore> {
    if (this.store) return this.store
    try {
      const value = JSON.parse(await readFile(this.path, 'utf8')) as SyncStore
      if (value.version !== 1 || !value.agents || typeof value.agents !== 'object' || Array.isArray(value.agents)) {
        throw new Error('Invalid session archival synchronization store')
      }
      for (const state of Object.values(value.agents)) {
        if (typeof state.ownerUserId !== 'string' || !state.intervals || typeof state.intervals !== 'object') {
          throw new Error('Invalid session archival synchronization entry')
        }
      }
      return (this.store = value)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return (this.store = { version: 1, agents: {} })
    }
  }

  private async persist(): Promise<void> {
    await atomicWriteText(this.path, JSON.stringify(this.store) + '\n')
  }

  /**
   * Intervals are the shared facts, compared by id. An open one this journal has never seen was archived elsewhere; one
   * this journal holds open that the cloud has closed was restored elsewhere. Anything only this journal knows is still
   * to be pushed. Runs before the push: the RPC refuses a state that leaves out another device's open interval.
   * Runs outside the outbox lock, because adopting takes the session's lock; only the acknowledgement is written under it.
   */
  private async adoptFromCloud(): Promise<unknown[]> {
    const auth = await this.deps.getAuth()
    if (!auth) return []
    // Cleared first: news arriving during the read asks again.
    this.adopting = false
    const failures: unknown[] = []
    try {
      const states = new Map((await this.deps.inventory()).archival.map((state) => [state.sessionId, state]))
      const held = (await this.bindings()).filter((b) => b.ownerUserId === auth.userId && b.agentUserId && states.has(b.sessionId))
      const open = held.flatMap(({ sessionId }) => states.get(sessionId)!.intervals.filter((i) => i.restoredAt === null).map((i) => i.id))
      const cloud = await (this.deps.readIntervals ?? agentSessionArchiveIntervals)(held.map((b) => b.agentUserId), open, auth.accessToken)
      for (const { agentUserId, sessionId } of held) {
        const local = states.get(sessionId)!
        if (local.removedIdentity?.userId === agentUserId) continue
        const known = new Map(local.intervals.map((i) => [i.id, i]))
        const news = cloud.filter((i) => i.agentUserId === agentUserId
          && (i.restoredAt === null ? !known.has(i.id) : known.get(i.id)?.restoredAt === null))
        // A restore first: a later archive of the same session opens after it.
        for (const { id, archivedAt, restoredAt } of news.sort((a, b) => Number(a.restoredAt === null) - Number(b.restoredAt === null))) {
          try {
            await this.deps.adoptCloud(sessionId, { id, archivedAt, restoredAt })
            await oneWriterAtATime(this.path, async () => {
              const store = await this.load()
              const state = store.agents[agentUserId] ?? (store.agents[agentUserId] = { ownerUserId: auth.userId, intervals: {} })
              // A restore made here since may have been pushed already: a closed interval is never recorded open again.
              if (restoredAt === null && Object.hasOwn(state.intervals, id)) return
              state.intervals[id] = restoredAt
              state.archivedAt = restoredAt === null ? archivedAt : null
              delete state.pending
              await this.persist()
            })
          } catch (error) {
            failures.push(error)
          }
        }
      }
    } catch (error) {
      failures.push(error)
    }
    if (failures.length) this.adopting = true
    return failures
  }

  private async bindings(): Promise<Array<{ agentUserId: string; ownerUserId: string | null | undefined; sessionId: string }>> {
    if (this.deps.bindings) return this.deps.bindings()
    return (await listAgents(this.deps.env ?? process.env, { includeGuests: true })).map((agent) => ({
      agentUserId: agent.gugu_user_id!, ownerUserId: cacheString(agent.cache, OWNER_CACHE_KEY), sessionId: boundSessionId(agent),
    }))
  }

  private async synchronize(): Promise<void> {
    // Recover the durable detach requests before sending ordinary lifecycle updates.
    // Inventory itself remains a read and cannot initiate membership changes.
    if (this.deps.retryDetachedArchives && await this.deps.getAuth()) await this.deps.retryDetachedArchives()
    const failures = this.adopting ? await this.adoptFromCloud() : []
    const refused: Refusal[] = []
    try {
      await oneWriterAtATime(this.path, () => this.pushStates(refused))
    } finally {
      // A restore holds the session lock before it enters the outbox. Never acquire it in reverse order.
      for (const { state, message } of refused) await this.deps.rejectOfflineRestore?.(state, message)
    }
    if (failures.length) throw new AggregateError(failures, 'Cloud archive state will be read again')
  }

  private async pushStates(refused: Refusal[], restore?: SessionArchivalState): Promise<void> {
    const inventory = restore ? { archival: [restore] } : await this.deps.inventory()
    if (!restore) await (this.deps.projectRoster ?? projectArchivalOntoRoster)(inventory.archival, this.deps.env ?? process.env)
    const auth = await this.deps.getAuth()
    if (!auth) return
    const deviceId = await this.deps.resolveDeviceId()
    if (!deviceId) return
    const store = await this.load()
    const states = new Map(inventory.archival.map((state) => [state.sessionId, state]))
    const bindings = await this.bindings()
    const failures: unknown[] = []
    for (const binding of bindings) {
      if (binding.ownerUserId !== auth.userId || !binding.agentUserId) continue
      const local = states.get(binding.sessionId)
      if (!local || local.revision === 0 || local.removedIdentity?.userId === binding.agentUserId) continue
      try {
        const previous = store.agents[binding.agentUserId]
        if (previous && previous.ownerUserId !== auth.userId) throw new Error('Session archival synchronization owner changed')
        const state = previous ?? (store.agents[binding.agentUserId] = { ownerUserId: auth.userId, intervals: {} })
        let rebased = false
        // Send at most one open and 255 closed intervals per RPC to bound offline history payloads.
        for (;;) {
          const click = restore ? undefined : Array.from(this.clicks).find(s => s.sessionId === local.sessionId && s.revision <= local.revision)
          const target = click ?? local
          if (!state.pending) {
            const intervals = changedIntervals(target, state)
            if (intervals.length === 0 && state.archivedAt === target.archivedAt) {
              if (!click) break
              this.clicks.delete(click)
              continue
            }
            const revision = await (this.deps.readRevision ?? agentSessionArchivalRevision)(binding.agentUserId, auth.accessToken)
            state.pending = { operationId: randomUUID(), revision: revision + 1, localRevision: target.revision, archivedAt: target.archivedAt, intervals }
            await this.persist()
          }
          const operation = state.pending
          try {
            const edge = (restore ?? click)?.intervals.at(-1)
            const live = edge && operation.intervals.some(i => i.id === edge.id && i.restoredAt === edge.restoredAt)
              ? { id: edge.id, edge: edge.restoredAt === null ? 'archived_at' as const : 'restored_at' as const } : undefined
            if (click && live) this.clicks.delete(click)
            await (this.deps.synchronize ?? syncAgentSessionArchival)(binding.agentUserId, deviceId, auth.accessToken, operation, live)
          } catch (error) {
            const message = operation.archivedAt === null && resourceLimitMessage(error)
            if (message) {
              // A definitive rejection rolled this operation back. Never replay it when capacity frees up.
              // A queued older restore may already have been superseded by another archive/restore cycle.
              const last = local.intervals.at(-1)
              const same = local.archivedAt === null && (operation.localRevision !== undefined
                ? operation.localRevision === local.revision
                : operation.intervals.some(i => i.id === last?.id && i.restoredAt === last?.restoredAt))
              if (click && click.revision === operation.localRevision) this.clicks.delete(click)
              if (same) refused.push({ state: local, message })
              delete state.pending
              await this.persist()
              if (same) break
              continue
            }
            if ((error as { code?: string }).code === 'PT409') {
              // Rebase from today's local journal, never from an old pending
              // archive that a later restore has already superseded.
              const latest = restore ?? (await this.deps.inventory()).archival.find((item) => item.sessionId === binding.sessionId)
              if (!latest) throw new Error('Session disappeared while archival synchronization was pending')
              state.pending = { operationId: randomUUID(), localRevision: latest.revision, archivedAt: latest.archivedAt, intervals: changedIntervals(latest, state),
                revision: 1 + await (this.deps.readRevision ?? agentSessionArchivalRevision)(binding.agentUserId, auth.accessToken) }
              await this.persist()
              if (restore && !rebased) { rebased = true; continue }
            }
            throw error
          }
          for (const interval of operation.intervals) state.intervals[interval.id] = interval.restoredAt
          state.archivedAt = operation.archivedAt
          delete state.pending
          await this.persist()
          // Re-read on a coalesced pass: archive/restore may have changed while
          // this operation was in flight. Never overwrite that newer journal.
        }
      } catch (error) {
        for (const click of this.clicks) if (click.sessionId === local.sessionId && click.revision <= local.revision) this.clicks.delete(click)
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Session archival synchronization is pending; local refusal remains active')
  }
}

export function startSessionpageAgentArchivalSync(deps: SessionpageArchivalSyncDeps) {
  const sync = new SessionpageAgentArchivalSync(deps)
  const log = createLogger('sessionpage/archival')
  const kick = (click?: SessionArchivalState) => { void sync.flush(click).catch((error: unknown) => log.warn({ err: error }, 'archive state synchronization will retry; local archive has already completed')) }
  const off = deps.subscribe((_reason, id) => {
    const click = id && deps.liveState?.(id)
    kick(click && !click.removedIdentity ? click : undefined)
  })
  const adopt = () => { void sync.adopt().catch((error: unknown) => log.warn({ err: error }, 'cloud archive state will be read again')) }
  const timer = setInterval(kick, 15_000)
  timer.unref()
  kick()
  return { sync, adopt, stop: () => { clearInterval(timer); off() } }
}
