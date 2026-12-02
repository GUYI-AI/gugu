import { changePhoneConversationQueue } from './phone-conversation-queue.mjs'
import { randomUUID } from 'node:crypto'
import { stableId, uuid } from './phone-agent-store.mjs'
import { SessionInputAdmissionError } from '../../../packages/core/src/shared/sessionInputAdmission.ts'
import { retryInterruptedPhoneJob } from './phone-agent-retry.mjs'
import { turnAnnotationSchema } from '../../../packages/session-core/src/acp/models/turn-annotations.ts'

const failure = (code, message) => new SessionInputAdmissionError(message, 'rejected', code)
const methods = new Set(['prefetchFiles', 'sessionQueue', 'sessionSnapshot', 'sessionAfter', 'sessionOlder', 'sessionSend', 'sessionRetry', 'sessionRespond', 'sessionOptions', 'sessionSetOption', 'sessionReloadModel'])

const inputId = (ownerId, sessionId, clientId) => stableId('phone-task-input', ownerId, sessionId, clientId)
// Comments join the fingerprint only when sent, so inputs admitted before them keep their fingerprints.
const inputFingerprint = (text, files, complete, digests, annotations = []) => stableId('phone-task-input-body', JSON.stringify([text.trim(), files.map((file) => [file.itemId, file.version]), ...(complete ? [true, digests] : []),
  ...(annotations.length ? [{ annotations }] : [])]))
/** Only a matching actual input job proves admission; a renderer upload flag cannot. */
export function phoneTaskInputReceipt(store, ownerId, agentUserId, input) {
  const existing = store.state.jobs[inputId(ownerId, input.conversationId, input.clientRequestId)]
  if (!existing) return null
  return existing.agentUserId === agentUserId && existing.inputFingerprint === inputFingerprint(input.text, input.files ?? [], input.requiresCompleteFiles, input.expectedFileDigests, input.annotations ?? []) ? 'accepted' : 'uncertain'
}

function validateTaskInput(input, requestId) {
  if (input.steerIfBusy) throw failure('unsupported', '手机任务当前不支持立即插话，请保留排队消息或取消后再发送')
  const files = Array.isArray(input.files) ? input.files : []
  if (input.annotations !== undefined && !turnAnnotationSchema.array().safeParse(input.annotations).success) throw failure('invalid_args', '评论无效')
  const annotations = input.annotations ?? []
  if (typeof input.text !== 'string' || (!input.text.trim() && !files.length && !annotations.length)) throw failure('invalid_args', '请先填写任务内容')
  try {
    const clientId = input.clientRequestId ? uuid(input.clientRequestId, 'clientRequestId') : requestId ?? randomUUID()
    const sessionId = uuid(typeof input.conversationId === 'string' ? input.conversationId.replace(/^session:/, '') : input.conversationId, 'session_id')
    return { clientId, sessionId, files, annotations }
  } catch (error) { throw failure('invalid_args', error.message) }
}

async function admitTaskInput({ ownerId, store, findSession, verifyAgent, admit }, input, { id, fingerprint, clientId, sessionId, files, annotations }) {
  const existing = store.state.jobs[id]
  if (existing) {
    if (existing.inputFingerprint !== fingerprint) throw new SessionInputAdmissionError('同一个发送请求不能更换任务内容，请先重试原消息', 'uncertain', 'invalid_args')
    if (!existing.clientMessageId) existing.clientMessageId = clientId
    // Replays confirm existing custody, even if permission was revoked after a lost ACK.
    // A prior save may have failed after entering memory; acknowledge only after it succeeds.
    await store.save()
  } else {
    const agent = findSession(sessionId)
    await verifyAgent(agent.agentUserId)
    // Keep the person's words; resolve files only when this job reaches the model.
    await admit({
      id, agentUserId: agent.agentUserId, clientMessageId: clientId, inputFingerprint: fingerprint, prompt: input.text.trim(),
      ...(files.length ? { files } : {}),
      ...(annotations.length ? { annotations: structuredClone(annotations) } : {}),
      ...(input.requiresCompleteFiles ? { requiresCompleteFiles: true, expectedFileDigests: structuredClone(input.expectedFileDigests) } : {}),
      route: { kind: 'task', senderUserId: ownerId, personalAdmission: 'owner-input' },
    })
  }
  return { accepted: true, messageId: id, admission: 'accepted' }
}

function createPhoneTaskSender(deps) {
  const { ownerId } = deps
  const admitting = new Map()
  return async (input, requestId) => {
    const { clientId, sessionId, files, annotations } = validateTaskInput(input, requestId)
    const id = inputId(ownerId, sessionId, clientId)
    const fingerprint = inputFingerprint(input.text, files, input.requiresCompleteFiles, input.expectedFileDigests, annotations)
    const pending = admitting.get(id)
    if (pending) {
      if (pending.fingerprint !== fingerprint) throw new SessionInputAdmissionError('原消息尚在确认，不能更换内容', 'uncertain', 'invalid_args')
      return pending.result
    }
    const result = admitTaskInput(deps, input, { id, fingerprint, clientId, sessionId, files, annotations })
    admitting.set(id, { fingerprint, result })
    try { return await result } finally { admitting.delete(id) }
  }
}

async function phoneTaskOptions(models, agent) {
  const catalog = await models.catalog()
  return { mode: null, effort: null,
    model: { selected: `platform:${agent.modelId}`, available: catalog.map((model) => ({ id: `platform:${model.id}`, name: model.display_name })) },
    modelMenu: { conversationSelection: { modelId: agent.modelId }, agentName: '手机 Agent',
      platformModels: catalog.map((model) => ({ id: model.id, displayName: model.display_name, creditMultiplier: model.credit_multiplier ?? null, contextWindow: model.context_window ?? null, reasoningEfforts: null, requiresMembership: model.requires_membership === true, hidden: model.hidden === true })),
      ownCatalog: null, ownAuth: null,
      liveSetting: { channel: 'acp-config-option', ack: 'ack-read-back', busy: 'reject', reloadRequired: false, recovery: 'none' } } }
}

async function changePhoneTaskModel(method, input, agent, { store, models, publish }) {
  if (agent.status === 'working' || Object.values(store.state.jobs).some((job) => job.agentUserId === agent.agentUserId && job.status === 'queued')) throw failure('session_busy', '手机任务正在运行，请结束或取消后再更换模型')
  if (method === 'sessionSetOption' && input.dimension !== 'model') throw failure('unsupported', '手机 Agent 当前只提供模型选择，权限由手机能力授权控制')
  if (method === 'sessionReloadModel' && input.modelSource !== 'platform') throw failure('unsupported', '手机 Agent 当前只支持咕咕平台模型')
  const selected = method === 'sessionSetOption' ? input.value : input.model
  if (typeof selected !== 'string' || !selected) throw failure('invalid_args', '请选择可用的平台模型')
  agent.modelId = await models.resolve(selected.startsWith('platform:') ? selected : `platform:${selected}`)
  await store.save()
  publish()
  return phoneTaskOptions(models, agent)
}

async function markPhoneTaskSeen(agent, { store, verifyAgent, publish }) {
  await verifyAgent(agent.agentUserId)
  const previous = agent.agentStatusSeen
  agent.agentStatusSeen = 1
  try { await store.save() }
  catch (error) { if (agent.agentStatusSeen === 1) agent.agentStatusSeen = previous; throw error }
  publish()
}

/** Task-page methods share the native and remote taskhost.call transport. No DM or workspace
 * pipe is needed; only a Java-originated native UI command may approve a phone operation. */
export function createPhoneTaskApi({ ownerId, store, models, timelines, actions, findSession, verifyAgent, admit, publish, interrupt, turnFiles }) {
  const send = createPhoneTaskSender({ ownerId, store, findSession, verifyAgent, admit })
  return async (channel, args, requestId, source = { kind: 'device-rpc' }) => {
    if (channel === 'sessions.markSessionSeen') {
      await markPhoneTaskSeen(findSession(args[0]), { store, verifyAgent, publish })
      return { value: undefined }
    }
    const method = channel.replace(/^sessionTimeline\./, '')
    if (!channel.startsWith('sessionTimeline.') || !methods.has(method)) return null
    const input = args[0]
    if (!input || typeof input !== 'object') throw failure('invalid_args', '手机任务请求缺少参数')
    if (method === 'sessionSend') return { value: await send(input, requestId) }
    const agent = findSession(input.conversationId)
    // The owner-scoped local record remains readable after the live identity moves or is
    // unavailable. Timeline methods still enforce their phone-data and history-clear proofs.
    if (method === 'sessionSnapshot') return { value: await timelines.snapshot(agent, input) }
    if (method === 'sessionAfter') return { value: await timelines.after(agent, input) }
    if (method === 'sessionOlder') return { value: await timelines.older(agent, input) }
    await verifyAgent(agent.agentUserId)
    let value
    if (method === 'sessionRetry') value = await retryInterruptedPhoneJob({ ownerId, store, agent, jobId: input.jobId, admit })
    else if (method === 'prefetchFiles') value = await turnFiles.prefetch(agent, input.files, source.signal)
    else if (method === 'sessionQueue') value = await changePhoneConversationQueue({ store, agent, action: input.action, interrupt, publish })
    else if (method === 'sessionRespond') {
      await actions().reconcile()
      value = await actions().respond(agent, input, source, admit)
      publish()
    } else if (method === 'sessionOptions') value = await phoneTaskOptions(models, agent)
    else value = await changePhoneTaskModel(method, input, agent, { store, models, publish })
    return { value }
  }
}
