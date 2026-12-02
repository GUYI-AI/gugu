import { clearedHistoryResult, historyClearEpoch } from '../../../packages/session-core/src/session-record/conversation-history-clear.ts'
import { readdir, stat, realpath } from 'node:fs/promises'
import { join, relative, isAbsolute } from 'node:path'
import { createPiJsonlSource } from '../../../packages/session-core/src/session-record/sources/pi-jsonl.ts'
import { createSessionTimeline } from '../../../packages/session-core/src/session-record/timeline.ts'
import { trimAfterResultForTransport, trimOlderForTransport, trimSnapshotForTransport } from '../../../packages/session-core/src/session-record/transport-trim.ts'
import { createPhoneLiveProjection } from './phone-agent-live.mjs'
import { phoneInputIdentity } from './phone-input-identity.mjs'
import { phoneInterruptionRevision } from './phone-task-outcomes.mjs'

const failure = (code, message) => Object.assign(new Error(message), { code })
const terminal = new Set(['done', 'failed', 'cancelled', 'interrupted'])
const permissionCodes = new Set(['revoked', 'not_granted', 'os_permission'])
const hiddenNotice = '手机数据授权已改变，旧记录已隐藏。可以发送新的任务。'
const timestamp = (value) => { const at = Date.parse(value); return Number.isFinite(at) ? at : undefined }
const message = (key, at, text, role = 'user') => ({ key, ...(at === undefined ? {} : { at }), event: { kind: 'message', role, messageId: key, text } })

async function checkAuthorization({ authorize, denied }, agent) {
  try { await authorize(agent) }
  catch (error) {
    // Only an explicit authorization failure may hide records; never mask source/IO errors.
    if (permissionCodes.has(error?.code)) denied.add(error)
    throw error
  }
}

const jobsOf = (store, agent) => Object.values(store.state.jobs).filter((job) => job.agentUserId === agent.agentUserId && (!job.contextEpoch || job.contextEpoch === agent.contextEpoch)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
const directoryOf = (root, agent) => agent.contextEpoch ? join(root, agent.sessionId, agent.contextEpoch, 'sessions') : join(root, agent.sessionId, 'sessions')

async function recordOf(root, agent) {
  const directory = directoryOf(root, agent)
  let path = agent.record?.contextEpoch === agent.contextEpoch ? agent.record.path : null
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

function phoneJobPromptMatches(entry, job, began) {
  return entry.event?.kind === 'message' && entry.event.role === 'user' && (entry.at ?? 0) >= (began ?? 0)
    && (entry.event.text === job.prompt || entry.event.text.startsWith(`${job.prompt}\n\nThe phone host handled this action on the real owner's confirmation`))
}

const phonePiRecordId = (entry) => /^pi:([^#]+)#/.exec(entry.key)?.[1]

function phoneJobTurnEnd(piEntries, job, began) {
  const inputIndex = piEntries.findIndex((entry) => job.inputRecordId
    ? phonePiRecordId(entry) === job.inputRecordId
    : phoneJobPromptMatches(entry, job, began))
  const inputKey = inputIndex < 0 ? null : phonePiRecordId(piEntries[inputIndex])
  const nextInput = piEntries.findIndex((entry, index) => index > inputIndex && entry.event?.kind === 'message' && entry.event.role === 'user' && phonePiRecordId(entry) !== inputKey)
  return job.status === 'done' && inputIndex >= 0
    ? piEntries.slice(inputIndex, nextInput < 0 ? undefined : nextInput).findLast((entry) => entry.boundary?.kind === 'turn_end')
    : undefined
}

function phoneNoticeEntries(job, end) {
  return (job.runtimeNotices ?? []).map((notice) => ({ key: notice.key, at: notice.at, ...(end && notice.at >= (end.at ?? 0) ? { before: end.key } : {}), event: { kind: 'session_notice', code: 'provider-notice', title: notice.title, detail: notice.description ?? notice.title } }))
}

function phoneJobEntries(job, piEntries) {
  if (job.status === 'queued') return []
  const began = timestamp(job.startedAt ?? job.createdAt)
  const ended = timestamp(job.finishedAt ?? job.startedAt ?? job.createdAt)
  const recorded = piEntries.some((entry) => (job.inputRecordId && phonePiRecordId(entry) === job.inputRecordId) || phoneJobPromptMatches(entry, job, began))
  // Completed Pi messages are stamped when the message starts; retry notices can arrive
  // after its end boundary. Keep those notices in their job's recorded turn, without
  // changing their timestamps or inventing another completion boundary.
  const end = phoneJobTurnEnd(piEntries, job, began)
  const entries = []
  // A queued/failed admission is a real user input, not an invented empty transcript.
  if (!recorded && job.status !== 'done') entries.push(message(`phone-input:${job.id}`, began, job.prompt))
  if (terminal.has(job.status) && job.status !== 'done') {
    if (!recorded && job.status !== 'interrupted') entries.push(message(`phone-failure:${job.id}`, ended, job.error ?? '手机任务已取消', 'assistant'))
    entries.push({ key: `phone-boundary:${job.id}`, at: ended, boundary: { kind: job.status === 'cancelled' ? 'turn_aborted' : 'turn_failed' } })
  }
  entries.push(...phoneNoticeEntries(job, end))
  return entries
}

function phoneFileEntries(agent, piEntries) {
  return piEntries.flatMap(entry => {
    if (entry.event?.kind !== 'message' || entry.event.role !== 'user') return [entry]
    const match = /^pi:([^#]+)#(\d+)$/.exec(entry.key)
    const original = match && agent.fileInputs?.[match[1]]
    if (!original) return [entry]
    return match[2] === '0' ? [{ ...entry, event: { ...entry.event, text: original.text, files: original.files, ...(original.annotations?.length ? { annotations: original.annotations } : {}), content: [{ type: 'text', text: original.text }], contentMode: 'replace' } }] : []
  })
}

function mergePhoneEntries(hostEntries, projected) {
  const before = new Map()
  const chronological = []
  for (const { before: boundary, ...entry } of [...hostEntries, ...projected.pending]) {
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

function sourceFor({ root, store, live }, agent, path) {
  let sink
  let piEntries = []
  let published = []
  let starting = false
  let pi = null
  const materialize = () => {
    if (!sink || starting) return
    const visible = phoneFileEntries(agent, piEntries)
    const projected = live.project(agent, visible)
    const hostEntries = jobsOf(store, agent).flatMap(job => phoneJobEntries(job, piEntries))
    const merged = mergePhoneEntries(hostEntries, projected)
    const prefix = published.length <= merged.length && published.every((entry, i) => JSON.stringify(entry) === JSON.stringify(merged[i]))
    if (!prefix) { sink.onReset('source_replaced'); published = [] }
    const changed = merged.slice(published.length)
    published = merged
    if (changed.length) sink.onEntries(changed)
  }
  return {
    locator: { harness: 'pi', providerSessionId: path ?? agent.sessionId, roots: [directoryOf(root, agent)] },
    async start(events) {
      sink = events; starting = true
      if (path) {
        pi = createPiJsonlSource({ harness: 'pi', providerSessionId: path, roots: [directoryOf(root, agent)] })
        await pi.start({ onEntries: (entries) => { piEntries.push(...entries); materialize() }, onReset: (reason) => { piEntries = []; published = []; sink.onReset(reason) } })
      }
      starting = false; materialize()
    },
    async catchUp() { await pi?.catchUp(); materialize() },
    stop() { pi?.stop(); sink = null },
  }
}

async function cachePhoneTimeline(runtime, agent, path, key, existing) {
  const { open } = runtime
  existing?.timeline.dispose()
  let settlementAt = null
  const timeline = await createSessionTimeline(sourceFor(runtime, agent, path), { sessionId: agent.sessionId, now: () => settlementAt ?? Date.now() })
  if (runtime.closed) { timeline.dispose(); throw failure('host_not_ready', '手机宿主已停止') }
  const cached = {
    key,
    timeline,
    settle(settlement) {
      settlementAt = settlement.resolvedAt
      try { timeline.settle({ itemId: settlement.itemId, optionId: settlement.optionId, by: settlement.resolvedBy }) } finally { settlementAt = null }
    },
  }
  open.set(agent.sessionId, cached)
  return cached
}

function syncPhoneTimeline({ store, confirmations }, agent, cached) {
  const pending = confirmations(agent)
  const asRequest = ({ itemId, kind, title, detail, options }) => ({ itemId, kind, title, detail, options })
  cached.timeline.syncPendingRequests(pending.map(asRequest))
  for (const settlement of pending) if (settlement.state === 'resolved') cached.settle(settlement)
  cached.timeline.syncPendingRequests(pending.filter((settlement) => settlement.state !== 'cancelled').map(asRequest))
  cached.timeline.syncQueuedPrompts(Object.values(store.state.jobs).filter((job) => job.agentUserId === agent.agentUserId && job.status === 'queued' && (!job.contextEpoch || job.contextEpoch === agent.contextEpoch)).map((job) => ({ id: job.id, text: job.prompt, ...(job.clientMessageId ? { clientMessageId: job.clientMessageId } : {}), ...(job.files?.length ? { files: job.files } : {}), ...(job.annotations?.length ? { annotations: job.annotations } : {}), ...(job.queueEdit ? { queueEdit: job.queueEdit } : {}) })))
}

async function loadPhoneTimeline(runtime, agent) {
  const { root, store, open, hidden } = runtime
  if (runtime.closed) throw failure('host_not_ready', '手机宿主已停止')
  await checkAuthorization(runtime, agent)
  hidden.get(agent.sessionId)?.timeline.dispose(); hidden.delete(agent.sessionId)
  const path = await recordOf(root, agent)
  if (!path && jobsOf(store, agent).some((job) => job.status === 'done')) throw failure('record_unreadable', '这条手机任务记录暂时无法读取，请重试；不会用摘要冒充完整转录')
  const key = `${agent.contextEpoch ?? 'legacy'}:${path ?? 'admitted'}:${phoneInterruptionRevision(jobsOf(store, agent))}`
  const existing = open.get(agent.sessionId)
  const cached = existing?.key === key ? existing : await cachePhoneTimeline(runtime, agent, path, key, existing)
  await cached.timeline.catchUp()
  syncPhoneTimeline(runtime, agent, cached)
  return cached.timeline
}

async function serializedPhoneRead(opening, agent, work) {
  // File discovery/source installation is serialized per session so simultaneous polls cannot
  // install two file watchers or answer with two unrelated epochs.
  const before = opening.get(agent.sessionId) ?? Promise.resolve()
  const pending = before.catch(() => undefined).then(work)
  opening.set(agent.sessionId, pending)
  try { return await pending } finally { if (opening.get(agent.sessionId) === pending) opening.delete(agent.sessionId) }
}

function hiddenPhoneTimeline(runtime, agent) {
  const { open, hidden, opening, live } = runtime
  return serializedPhoneRead(opening, agent, async () => {
    if (runtime.closed) throw failure('host_not_ready', '手机宿主已停止')
    open.get(agent.sessionId)?.timeline.dispose(); open.delete(agent.sessionId); live.reset(agent.sessionId)
    const key = agent.contextEpoch ?? 'legacy'
    let cached = hidden.get(agent.sessionId)
    if (cached?.key !== key) {
      cached?.timeline.dispose()
      const at = Date.now()
      const safe = await createSessionTimeline({
        locator: { harness: 'pi', providerSessionId: 'phone-permission-hidden', roots: [] },
        async start(events) {
          events.onEntries([
            { key: 'phone-permission-hidden:notice', at, event: { kind: 'session_notice', code: 'provider-notice', title: hiddenNotice, detail: hiddenNotice } },
            { key: 'phone-permission-hidden:end', at, boundary: { kind: 'turn_end', stopReason: 'end_turn' } },
          ])
        },
        async catchUp() {}, stop() {},
      }, { sessionId: `phone-permission-hidden:${agent.sessionId}` })
      if (runtime.closed) { safe.dispose(); throw failure('host_not_ready', '手机宿主已停止') }
      cached = { key, timeline: safe }; hidden.set(agent.sessionId, cached)
    }
    return cached.timeline
  })
}

function identifyPhoneRead(store, agent, raw) {
  const identify = turns => phoneInputIdentity(turns, jobsOf(store, agent), agent.inputIdentities?.epoch === agent.contextEpoch ? agent.inputIdentities.records : undefined)
  return Array.isArray(raw.turns) ? { ...raw, turns: identify(raw.turns) }
    : raw.ok === true && raw.batch ? { ...raw, batch: { ...raw.batch, turns: identify(raw.batch.turns) } }
    : raw.ok === false && raw.snapshot ? { ...raw, snapshot: { ...raw.snapshot, turns: identify(raw.snapshot.turns) } } : raw
}

async function deliverPhoneRead(runtime, agent, read) {
  const { historyFloor, opening, store } = runtime
  const epoch = agent.contextEpoch
  const floor = await historyFloor(agent)
  const raw = read(await serializedPhoneRead(opening, agent, () => loadPhoneTimeline(runtime, agent)), floor)
  const value = identifyPhoneRead(store, agent, raw)
  // File IO can overlap revocation or a new permission epoch. The check before opening a
  // record alone cannot authorize handing its contents back after those asynchronous reads.
  await checkAuthorization(runtime, agent)
  if (agent.contextEpoch !== epoch) throw failure('record_unreadable', '手机任务上下文已更新，请重新读取时间线')
  return clearedHistoryResult(value, floor)
}

async function readPhoneTimeline(runtime, agent, read) {
  try { return await deliverPhoneRead(runtime, agent, read) }
  catch (error) {
    if (!runtime.denied.has(error)) throw error
    return read(await hiddenPhoneTimeline(runtime, agent))
  }
}

const pageSize = (input) => { if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) throw failure('invalid_args', '手机任务读取轮数必须是正整数') }

function validatePhoneCursor(cursor) {
  if (!cursor || typeof cursor.epoch !== 'string' || !Number.isSafeInteger(cursor.seq) || cursor.seq < 0) throw failure('invalid_args', '手机任务时间线游标无效')
}

function phoneAfterPage(read, input, floor) {
  const suffix = floor ? historyClearEpoch(floor) : ''
  const result = floor && !input.cursor.epoch.endsWith(suffix)
    ? { ok: false, reset: 'epoch_changed', snapshot: read.getSnapshot() }
    : read.getAfter(suffix ? { ...input.cursor, epoch: input.cursor.epoch.slice(0, -suffix.length) } : input.cursor)
  return input.trim ? trimAfterResultForTransport(result) : result
}

/** Decode Pi's actual JSONL with the existing source/reducer. The host journal supplies only
 * admitted inputs and real failures before Pi could open a record, plus interrupted boundaries. */
export function createPhoneTimelineRuntime({ root, store, authorize, historyFloor = async () => null, confirmations = () => [] }) {
  const open = new Map()
  const hidden = new Map()
  const opening = new Map()
  const live = createPhoneLiveProjection()
  const runtime = { root, store, authorize, historyFloor, confirmations, open, hidden, opening, live, denied: new WeakSet(), closed: false }
  return {
    live(agent, job, event) {
      if (!runtime.closed) live.accept(agent, job, event)
    },
    async finish(agent, job) {
      await open.get(agent.sessionId)?.timeline.catchUp()
      live.finish(agent, job)
    },
    reset(sessionId) {
      live.reset(sessionId)
      open.get(sessionId)?.timeline.dispose()
      open.delete(sessionId)
      hidden.get(sessionId)?.timeline.dispose()
      hidden.delete(sessionId)
    },
    async snapshot(agent, input) {
      pageSize(input)
      return readPhoneTimeline(runtime, agent, (read) => {
        const result = read.getSnapshot({ limit: input.limit })
        return input.trim ? trimSnapshotForTransport(result) : result
      })
    },
    async after(agent, input) {
      validatePhoneCursor(input.cursor)
      return readPhoneTimeline(runtime, agent, (read, floor) => phoneAfterPage(read, input, floor))
    },
    async older(agent, input) {
      pageSize(input)
      if (typeof input.beforeTurnId !== 'string') throw failure('invalid_args', '请指定要往前读取的任务轮次')
      return readPhoneTimeline(runtime, agent, (read) => {
        const result = read.getOlder(input)
        return input.trim ? trimOlderForTransport(result) : result
      })
    },
    async close() {
      runtime.closed = true
      await Promise.allSettled([...opening.values()])
      for (const { timeline } of [...open.values(), ...hidden.values()]) timeline.dispose()
      open.clear()
      hidden.clear()
      live.clear()
    },
  }
}
