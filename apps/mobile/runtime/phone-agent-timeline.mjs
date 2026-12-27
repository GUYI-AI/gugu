import { readdir, stat, realpath } from 'node:fs/promises'
import { join, relative, isAbsolute } from 'node:path'
import { createPiJsonlSource } from '../../../packages/session-core/src/session-record/sources/pi-jsonl.ts'
import { createSessionTimeline } from '../../../packages/session-core/src/session-record/timeline.ts'
import { PHONE_TOOL_NAMES } from '../../../packages/session-core/src/acp/transport/gugu-tool-identity.ts'
import { trimAfterResultForTransport, trimOlderForTransport, trimSnapshotForTransport } from '../../../packages/session-core/src/session-record/transport-trim.ts'
import { createPhoneLiveProjection } from './phone-agent-live.mjs'
import { phoneInputIdentity } from './phone-input-identity.mjs'
import { phoneInterruptionRevision } from './phone-task-outcomes.mjs'
import { phoneText } from './phone-text.mjs'

const failure = (code, message) => Object.assign(new Error(message), { code })
const terminal = new Set(['done', 'failed', 'cancelled', 'interrupted'])
const permissionCodes = new Set(['revoked', 'not_granted', 'os_permission'])
const piRecordId = ({ key }) => /^pi:([^#]+)#/.exec(key)?.[1]
const timestamp = (value) => { const at = Date.parse(value); return Number.isFinite(at) ? at : undefined }
const message = (key, at, text, role = 'user') => ({ key, ...(at === undefined ? {} : { at }), event: { kind: 'message', role, messageId: key, text } })

/** Decode Pi's JSONL. The host journal supplies admitted inputs, real failures and interruption boundaries. */
export function createPhoneTimelineRuntime({ root, store, authorize, confirmations = () => [], changed = () => {} }) {
  const open = new Map()
  const opening = new Map()
  const live = createPhoneLiveProjection()
  let closed = false
  /** Whether the agent still sees what its context holds. Only an explicit refusal says it does not; any other error is one. */
  const agentSees = async (agent) => {
    try { await authorize(agent); return true }
    catch (error) {
      if (permissionCodes.has(error?.code)) return false
      throw error
    }
  }
  const jobsOf = (agent) => Object.values(store.state.jobs).filter((job) => job.agentUserId === agent.agentUserId).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const epochOf = (agent, job) => job.contextEpoch ?? agent.contextEpoch
  /** What ran in a context that ended is not run again (`stale_context`). */
  const endedJobs = (agent) => jobsOf(agent).filter((job) => epochOf(agent, job) !== agent.contextEpoch).map((job) => job.id)
  /** The session's contexts, oldest first. The host starts a new one when the phone data in the last may no longer be read. */
  const epochsOf = (agent) => [...new Set(jobsOf(agent).map((job) => epochOf(agent, job)).filter((epoch) => epoch !== agent.contextEpoch)), agent.contextEpoch]
  const discard = (map, sessionId) => { map.get(sessionId)?.timeline.dispose(); map.delete(sessionId) }
  const directoryOf = (agent, epoch) => join(root, agent.sessionId, epoch, 'sessions')
  const recordOf = async (agent, epoch) => {
    const directory = directoryOf(agent, epoch)
    let path = agent.record?.contextEpoch === epoch ? agent.record.path : null
    if (!path) {
      let files
      try { files = (await readdir(directory)).filter((name) => name.endsWith('.jsonl')).sort() } catch (error) { if (error.code !== 'ENOENT') throw error; files = [] }
      path = files.length ? join(directory, files.at(-1)) : null
    }
    if (!path) return null
    const part = relative(directory, path)
    if (!part || part.startsWith('..') || isAbsolute(part)) throw failure('record_unreadable', '手机会话记录不属于这条任务')
    try {
      const resolved = await realpath(path)
      const base = await realpath(directory)
      const inside = relative(base, resolved)
      if (inside.startsWith('..') || isAbsolute(inside) || !(await stat(resolved)).isFile()) throw failure('record_unreadable', '手机会话记录路径无效')
      return resolved
    } catch (error) { if (error.code !== 'ENOENT') throw error; return null }
  }
  const hostEntries = (jobs, piEntries) => jobs.flatMap((job) => {
    if (job.status === 'queued') return []
    const began = timestamp(job.startedAt ?? job.createdAt)
    const ended = timestamp(job.finishedAt ?? job.startedAt ?? job.createdAt)
    const isRecordedPrompt = ({ event, at }) => event?.kind === 'message' && event.role === 'user' && (at ?? 0) >= (began ?? 0)
      && (event.text === job.prompt || event.text.startsWith(`${job.prompt}\n\nThe phone host handled this action on the real owner's confirmation`))
    const recorded = piEntries.some((entry) => (job.inputRecordId && piRecordId(entry) === job.inputRecordId) || isRecordedPrompt(entry))
    // A retry notice belongs to its recorded turn even when it arrives after the end boundary.
    const inputIndex = piEntries.findIndex((entry) => job.inputRecordId ? piRecordId(entry) === job.inputRecordId : isRecordedPrompt(entry))
    const inputKey = inputIndex < 0 ? null : piRecordId(piEntries[inputIndex])
    const nextInput = piEntries.findIndex((entry, index) => index > inputIndex && entry.event?.kind === 'message' && entry.event.role === 'user' && piRecordId(entry) !== inputKey)
    const end = job.status === 'done' && inputIndex >= 0
      ? piEntries.slice(inputIndex, nextInput < 0 ? undefined : nextInput).findLast((entry) => entry.boundary?.kind === 'turn_end')
      : undefined
    const entries = []
    // A queued/failed admission is a real user input, not an invented empty transcript.
    if (!recorded && job.status !== 'done') entries.push(message(`phone-input:${job.id}`, began, job.prompt))
    if (terminal.has(job.status) && job.status !== 'done') {
      if (!recorded && job.status !== 'interrupted') entries.push(message(`phone-failure:${job.id}`, ended, job.error ?? phoneText().phoneTaskCancelled, 'assistant'))
      entries.push({ key: `phone-boundary:${job.id}`, at: ended, boundary: { kind: job.status === 'cancelled' ? 'turn_aborted' : 'turn_failed' } })
    }
    entries.push(...(job.runtimeNotices ?? []).map((notice) => ({ key: notice.key, at: notice.at, ...(end && notice.at >= (end.at ?? 0) ? { before: end.key } : {}), event: { kind: 'session_notice', code: 'provider-notice', title: notice.title, detail: notice.description ?? notice.title } })))
    return entries
  })
  const jobsIn = (agent, epoch) => jobsOf(agent).filter((job) => epochOf(agent, job) === epoch)
  /** A turn that ended is in its record: one that is not there was lost with it. */
  const recordLost = (jobs, piEntries) => jobs.some((job) => job.status === 'done' && !piEntries.some((entry) => !job.inputRecordId || piRecordId(entry) === job.inputRecordId))
  /** A line of its own turn: a turn keeps only one. */
  const line = (key, reason, title) => [{ key, event: { kind: 'context_reset', reason, title } }, { key: `${key}:end`, boundary: { kind: 'turn_end', stopReason: 'end_turn' } }]
  /** `contexts`: `{epoch, path, seen, broken}`, oldest first; the owner reads them all, whichever the agent still sees. */
  const sourceFor = (agent, contexts) => {
    let sink
    let published = []
    let starting = false
    let pi = null
    const parts = contexts.map((context) => ({ ...context, piEntries: [] }))
    const entriesOf = ({ epoch, piEntries }) => {
      const visible = piEntries.flatMap(entry => {
        if (entry.event?.kind !== 'message' || entry.event.role !== 'user') return [entry]
        const match = /^pi:([^#]+)#(\d+)$/.exec(entry.key)
        const original = match && agent.fileInputs?.[match[1]]
        if (!original) return [entry]
        return match[2] === '0' ? [{ ...entry, event: { ...entry.event, text: original.text, ...(original.annotations?.length ? { annotations: original.annotations } : {}), content: [{ type: 'text', text: original.text }], contentMode: 'replace' } }] : []
      })
      const projected = epoch === agent.contextEpoch ? live.project(agent, visible) : { base: visible, pending: [] }
      const before = new Map()
      const chronological = []
      for (const { before: boundary, ...entry } of [...hostEntries(jobsIn(agent, epoch), piEntries), ...projected.pending]) {
        if (!boundary) chronological.push(entry)
        else before.set(boundary, [...(before.get(boundary) ?? []), entry])
      }
      const host = chronological.map((entry, order) => ({ entry, order })).sort((a, b) => (a.entry.at ?? 0) - (b.entry.at ?? 0) || a.order - b.order).map(({ entry }) => entry)
      const merged = []
      let index = 0
      for (const entry of projected.base) {
        while (index < host.length && (host[index].at ?? 0) < (entry.at ?? 0)) merged.push(host[index++])
        merged.push(...(before.get(entry.key) ?? []), entry)
      }
      merged.push(...host.slice(index))
      return merged
    }
    const materialize = () => {
      if (!sink || starting) return
      const merged = parts.flatMap((part) => {
        const entries = entriesOf(part)
        // An ended context whose record is gone says so in its place, and the rest of the chat still opens.
        if (part.broken) entries.push(...line(`phone-record:${part.epoch}`, 'Record unreadable', phoneText().earlierUnreadable))
        return part.seen || !entries.length ? entries : [...entries, ...line(`phone-access:${part.epoch}`, 'Phone data access changed', phoneText().accessChanged)]
      })
      const prefix = published.length <= merged.length && published.every((entry, i) => JSON.stringify(entry) === JSON.stringify(merged[i]))
      if (!prefix) { sink.onReset('source_replaced'); published = [] }
      const changed = merged.slice(published.length)
      published = merged
      if (changed.length) sink.onEntries(changed)
    }
    return {
      locator: { harness: 'pi', providerSessionId: parts.at(-1).path ?? agent.sessionId, roots: parts.map((part) => directoryOf(agent, part.epoch)), toolNames: PHONE_TOOL_NAMES },
      async start(events) {
        sink = events; starting = true
        for (const part of parts) {
          if (!part.path) { part.broken ||= part !== parts.at(-1) && recordLost(jobsIn(agent, part.epoch), []); continue }
          const source = createPiJsonlSource({ harness: 'pi', providerSessionId: part.path, roots: [directoryOf(agent, part.epoch)] })
          const reading = source.start({ onEntries: (entries) => { part.piEntries.push(...entries); materialize() }, onReset: (reason) => { part.piEntries = []; published = []; sink.onReset(reason) } })
          if (part === parts.at(-1)) { pi = source; await reading; continue }
          // Nothing is added to an ended context: read once.
          try { await reading; part.broken = recordLost(jobsIn(agent, part.epoch), part.piEntries) } catch { part.broken = true } finally { source.stop() }
        }
        starting = false; materialize()
      },
      async catchUp() { await pi?.catchUp(); materialize() },
      stop() { pi?.stop(); sink = null },
    }
  }
  const load = async (agent) => {
    if (closed) throw failure('host_not_ready', phoneText().stopped)
    const seen = await agentSees(agent)
    const contexts = []
    for (const epoch of epochsOf(agent)) {
      if (epoch !== agent.contextEpoch) { contexts.push(await recordOf(agent, epoch).then((path) => ({ epoch, path, seen: false }), () => ({ epoch, path: null, seen: false, broken: true }))); continue }
      const path = await recordOf(agent, epoch)
      if (!path && jobsIn(agent, epoch).some((job) => job.status === 'done')) throw failure('record_unreadable', phoneText().recordUnreadable)
      contexts.push({ epoch, path, seen })
    }
    const key = JSON.stringify([contexts, phoneInterruptionRevision(jobsOf(agent))])
    let cached = open.get(agent.sessionId)
    if (cached?.key !== key) {
      cached?.timeline.dispose()
      let settlementAt = null
      const timeline = await createSessionTimeline(sourceFor(agent, contexts), { sessionId: agent.sessionId, now: () => settlementAt ?? Date.now() })
      if (closed) { timeline.dispose(); throw failure('host_not_ready', phoneText().stopped) }
      cached = { key, timeline, settle: (settlement) => {
        settlementAt = settlement.resolvedAt
        try { timeline.settle({ itemId: settlement.itemId, optionId: settlement.optionId, by: settlement.resolvedBy }) } finally { settlementAt = null }
      } }; open.set(agent.sessionId, cached)
    }
    await cached.timeline.catchUp()
    // A question the agent may no longer act on is not asked.
    const pending = confirmations(agent).filter((settlement) => seen || settlement.state !== 'pending')
    const asRequest = ({ itemId, kind, title, detail, description, options }) => ({ itemId, kind, title, detail, description, options })
    cached.timeline.syncPendingRequests(pending.map(asRequest))
    for (const settlement of pending) if (settlement.state === 'resolved') cached.settle(settlement)
    cached.timeline.syncPendingRequests(pending.filter((settlement) => settlement.state !== 'cancelled').map(asRequest))
    cached.timeline.syncQueuedPrompts(Object.values(store.state.jobs).filter((job) => job.status === 'queued' && job.agentUserId === agent.agentUserId && epochOf(agent, job) === agent.contextEpoch).map((job) => ({ id: job.id, text: job.prompt, ...(job.clientMessageId ? { clientMessageId: job.clientMessageId } : {}), ...(job.annotations?.length ? { annotations: job.annotations } : {}), ...(job.queueEdit ? { queueEdit: job.queueEdit } : {}) })))
    return cached.timeline
  }
  const serialized = async (agent, work) => {
    // One file watcher and epoch per session, including simultaneous reads.
    const before = opening.get(agent.sessionId) ?? Promise.resolve()
    const pending = before.catch(() => undefined).then(work)
    opening.set(agent.sessionId, pending)
    try { return await pending } finally { if (opening.get(agent.sessionId) === pending) opening.delete(agent.sessionId) }
  }
  const timeline = (agent) => serialized(agent, () => load(agent))
  const readable = async (agent, read) => {
    const epoch = agent.contextEpoch
    // Every read reads the turn store (@@@no-resident-turns): each is asynchronous.
    const raw = await read(await timeline(agent))
    const identify = turns => phoneInputIdentity(turns, jobsOf(agent), agent.inputIdentities?.epoch === agent.contextEpoch ? agent.inputIdentities.records : undefined, endedJobs(agent))
    const value = Array.isArray(raw.turns) ? { ...raw, turns: identify(raw.turns) }
      : raw.ok === true && raw.batch ? { ...raw, batch: { ...raw.batch, turns: identify(raw.batch.turns) } }
      : raw.ok === false && raw.snapshot ? { ...raw, snapshot: { ...raw.snapshot, turns: identify(raw.snapshot.turns) } } : raw
    if (agent.contextEpoch !== epoch) throw failure('record_unreadable', phoneText().recordChanged)
    return value
  }
  const pageSize = (input) => { if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) throw failure('invalid_args', '手机任务读取轮数必须是正整数') }
  return {
    live(agent, job, event) { if (!closed) { live.accept(agent, job, event); changed(agent.sessionId) } },
    async finish(agent, job) { await open.get(agent.sessionId)?.timeline.catchUp(); live.finish(agent, job); changed(agent.sessionId) },
    reset(sessionId) { live.reset(sessionId); discard(open, sessionId); changed(sessionId) },
    async snapshot(agent, input) { pageSize(input); return readable(agent, async (read) => { const result = await read.getSnapshot({ limit: input.limit }); return input.trim ? trimSnapshotForTransport(result) : result }) },
    async after(agent, input) { if (!input.cursor || typeof input.cursor.epoch !== 'string' || !Number.isSafeInteger(input.cursor.seq) || input.cursor.seq < 0) throw failure('invalid_args', '手机任务时间线游标无效'); return readable(agent, async (read) => { const result = await read.getAfter(input.cursor); return input.trim ? trimAfterResultForTransport(result) : result }) },
    async older(agent, input) { pageSize(input); if (typeof input.beforeTurnId !== 'string') throw failure('invalid_args', '请指定要往前读取的任务轮次'); return readable(agent, async (read) => { const result = await read.getOlder(input); return input.trim ? trimOlderForTransport(result) : result }) },
    async close() { closed = true; await Promise.allSettled([...opening.values()]); for (const { timeline } of open.values()) timeline.dispose(); open.clear(); live.clear() },
  }
}
