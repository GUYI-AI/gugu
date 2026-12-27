import { changePhoneConversationQueue, phoneAgentLifeView } from './phone-conversation-queue.mjs'
import { randomUUID } from 'node:crypto'
import { stableId, uuid } from './phone-agent-store.mjs'
import { SessionInputAdmissionError } from '../../../packages/core/src/shared/sessionInputAdmission.ts'
import { retryInterruptedPhoneJob } from './phone-agent-retry.mjs'
import { attentionEvents } from './phone-attention.mjs'
import { CONTEXT_COMMAND } from '../../../packages/session-core/src/acp/commands.ts'
import { turnAnnotationSchema } from '../../../packages/session-core/src/acp/models/turn-annotations.ts'
import { phoneText } from './phone-text.mjs'

const failure = (code, message) => new SessionInputAdmissionError(message, 'rejected', code)
const timelineReads = { sessionSnapshot: 'snapshot', sessionAfter: 'after', sessionOlder: 'older' }
const methods = new Set([...Object.keys(timelineReads), 'sessionQueue', 'sessionSend', 'sessionRetry', 'sessionRespond', 'sessionOptions', 'sessionSetOption', 'sessionReloadModel'])

const inputId = (ownerId, sessionId, clientId) => stableId('phone-task-input', ownerId, sessionId, clientId)
// The receipt covers the original wire body, including the ordered file ids from clients that sent files separately.
const inputFingerprint = (text, files, annotations = []) => stableId('phone-task-input-body', JSON.stringify([text.trim(), files.map(file => file.itemId),
  ...(annotations.length ? [{ annotations }] : [])]))
/**
 * @@@legacy-shim - a client released before a turn's files were linked in its words sends them beside the words
 * (`files`), each with the lines its agent reads (`promptText`): those lines go after the words, as such a host read
 * them. Remove with the desktop host's `withLegacyTurnFiles`, once clients from before this change are under 5% of
 * 14-day heartbeats.
 */
const inputText = (input) => {
  const lines = Array.isArray(input.files) ? input.files.flatMap((file) => typeof file?.promptText === 'string' && file.promptText.trim() ? [file.promptText] : []) : []
  return lines.length ? [input.text.trim(), ...lines].filter(Boolean).join('\n\n') : input.text
}

/** Task-page methods share the native and remote taskhost.call transport. No DM or workspace
 * pipe is needed; only a Java-originated native UI command may approve a phone operation. */
export function createPhoneTaskApi({ ownerId, store, models, timelines, actions, findSession, verifyAgent, admit, publish, interrupt }) {
  const admitting = new Map()
  const send = async (input, requestId) => {
    if (input.annotations !== undefined && !turnAnnotationSchema.array().safeParse(input.annotations).success) throw failure('invalid_args', phoneText().commentsInvalid)
    const annotations = input.annotations ?? []
    if (typeof input.text !== 'string') throw failure('invalid_args', phoneText().taskEmpty)
    if (input.files !== undefined && (!Array.isArray(input.files) || input.files.some(file =>
      !file || typeof file.itemId !== 'string' || !file.itemId || typeof file.promptText !== 'string' || !file.promptText.trim()))) {
      throw failure('invalid_args', phoneText().attachmentsInvalid)
    }
    const text = inputText(input)
    if (!text.trim() && !annotations.length) throw failure('invalid_args', phoneText().taskEmpty)
    let clientId, sessionId
    try {
      clientId = input.clientRequestId ? uuid(input.clientRequestId, 'clientRequestId') : requestId ?? randomUUID()
      sessionId = uuid(typeof input.conversationId === 'string' ? input.conversationId.replace(/^session:/, '') : input.conversationId, 'session_id')
    } catch (error) { throw failure('invalid_args', error.message) }
    const id = inputId(ownerId, sessionId, clientId)
    const fingerprint = inputFingerprint(input.text, input.files ?? [], annotations)
    const pending = admitting.get(id)
    if (pending) {
      if (pending.fingerprint !== fingerprint) throw new SessionInputAdmissionError(phoneText().sendUnconfirmed, 'uncertain', 'invalid_args')
      return pending.result
    }
    let fresh = false
    const result = (async () => {
      const existing = store.state.jobs[id]
      if (existing) {
        if (existing.inputFingerprint !== fingerprint) throw new SessionInputAdmissionError(phoneText().sendChanged, 'uncertain', 'invalid_args')
        // Replays confirm existing custody, even if permission was revoked after a lost ACK.
        // A prior save may have failed after entering memory; acknowledge only after it succeeds.
        existing.clientMessageId ||= clientId
        await store.save()
      } else {
        // Refused before custody, so the running turn is not stopped for it.
        if (CONTEXT_COMMAND.test(text)) throw failure('unsupported', phoneText().commandUnsupported)
        const agent = findSession(sessionId)
        await verifyAgent(agent.agentUserId)
        // The person's words; the files sent with them are linked in them (`fileLinkLines`).
        fresh = true
        await admit({ id, agentUserId: agent.agentUserId, clientMessageId: clientId, inputFingerprint: fingerprint, prompt: text.trim(), ...(annotations.length ? { annotations: structuredClone(annotations) } : {}), route: { kind: 'task', senderUserId: ownerId, personalAdmission: 'owner-input' }, ...(input.steerIfBusy ? { steerIfBusy: true } : {}) })
      }
      return { accepted: true, messageId: id, admission: 'accepted' }
    })()
    admitting.set(id, { fingerprint, result })
    let admitted
    try { admitted = await result } finally { admitting.delete(id) }
    // An insert: the phone agent takes nothing mid-reply, so its running turn stops and this input goes next (send now on
    // the waiting input it just became). It is already in custody, so a failed stop is logged, not reported as a failed send.
    // Once, on its first admission: a retry of the same input confirms custody and stops nothing (as the iOS host).
    if (fresh && input.steerIfBusy) await interruptForInsert(sessionId, id, clientId)
    return admitted
  }
  const interruptForInsert = async (sessionId, id, messageId) => {
    if (store.state.jobs[id]?.status !== 'queued') return
    await changePhoneConversationQueue({ store, agent: findSession(sessionId), action: { kind: 'send-now', id: messageId }, interrupt, publish })
      .catch(error => console.error('phone task: interrupt for an insert failed', error))
  }
  const options = async (agent) => {
    const catalog = await models.catalog()
    return { mode: null, effort: null,
      // Catalog ids as they are: the composer reads them as this session's own platform models and switches in place (#4846).
      model: { selected: agent.modelId, available: catalog.map((model) => ({ id: model.id, name: model.display_name })) },
      modelMenu: { conversationSelection: { modelId: agent.modelId }, agentName: phoneText().agentName,
        platformModels: catalog.map((model) => ({ id: model.id, displayName: model.display_name, creditMultiplier: model.credit_multiplier ?? null, contextWindow: model.context_window ?? null, reasoningEfforts: null, requiresMembership: model.requires_membership === true, hidden: model.hidden === true })),
        ownCatalog: null, ownAuth: null,
        liveSetting: { channel: 'acp-config-option', ack: 'ack-read-back', reloadRequired: false, recovery: 'none' } } }
  }
  const changeModel = async (method, input, agent) => {
    // A job takes its model lease when it starts (phone-agent-host `models.issue`): a change made while one runs is the next job's model.
    if (method === 'sessionSetOption' && input.dimension !== 'model') throw failure('unsupported', phoneText().modelOnly)
    if (method === 'sessionReloadModel' && input.modelSource !== 'platform') throw failure('unsupported', phoneText().guguModelsOnly)
    const selected = method === 'sessionSetOption' ? input.value : input.model
    if (typeof selected !== 'string' || !selected) throw failure('invalid_args', phoneText().chooseModel)
    agent.modelId = await models.resolve(selected.startsWith('platform:') ? selected : `platform:${selected}`)
    await store.save(); publish()
    return options(agent)
  }
  return async (channel, args, requestId, source = { kind: 'device-rpc' }) => {
    if (channel === 'sessions.attentionEvents') {
      if (args[0] !== null && !Number.isInteger(args[0])) throw failure('invalid_args', 'attentionEvents takes a journal cursor or null')
      return { value: attentionEvents(store, args[0]) }
    }
    if (channel === 'sessions.markSessionSeen') {
      const agent = findSession(args[0])
      await verifyAgent(agent.agentUserId)
      const previous = agent.agentStatusSeen
      agent.agentStatusSeen = 1
      try { await store.save() }
      catch (error) { if (agent.agentStatusSeen === 1) agent.agentStatusSeen = previous; throw error }
      publish()
      return { value: undefined }
    }
    // What waits, read like the timeline: the owner's own record, whatever the live identity is now.
    if (channel === 'sessions.lifeView') return { value: phoneAgentLifeView(store, findSession(args[0])).view }
    const method = channel.replace(/^sessionTimeline\./, '')
    if (!channel.startsWith('sessionTimeline.') || !methods.has(method)) return null
    const input = args[0]
    if (!input || typeof input !== 'object') throw failure('invalid_args', '手机任务请求缺少参数')
    if (method === 'sessionSend') return { value: await send(input, requestId) }
    const agent = findSession(input.conversationId)
    // The owner-scoped local record remains readable after the live identity moves or is
    // unavailable. Timeline methods still enforce their phone-data and history-clear proofs.
    const read = timelineReads[method]
    if (read) return { value: await timelines[read](agent, input) }
    await verifyAgent(agent.agentUserId)
    let value
    if (method === 'sessionRetry') value = await retryInterruptedPhoneJob({ ownerId, store, agent, jobId: input.jobId, admit })
    else if (method === 'sessionQueue') value = await changePhoneConversationQueue({ store, agent, action: input.action, interrupt, publish })
    else if (method === 'sessionRespond') {
      await actions().reconcile()
      value = await actions().respond(agent, input, source, admit)
      publish()
    } else if (method === 'sessionOptions') value = await options(agent)
    else value = await changeModel(method, input, agent)
    return { value }
  }
}
