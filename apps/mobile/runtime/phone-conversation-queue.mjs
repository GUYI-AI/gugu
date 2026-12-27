import { CONTEXT_COMMAND } from '../../../packages/session-core/src/acp/commands.ts'
import { isPhoneOwnerInput } from './phone-conversation-publications.mjs'
import { phoneLifeView, phoneWaits } from './phone-life-view.mjs'
import { phoneText } from './phone-text.mjs'

const failure = message => Object.assign(new Error(message), { code: 'queue_update_failed' })
/** The identity a reader knows a queued job by: the message the person sent, where there is one. */
export const phoneMessageId = job => job.clientMessageId ?? job.id

/** This phone's queued inputs in the order they go, each with its session. */
const queuedInputs = store => Object.values(store.state.jobs).flatMap(job => {
  const owner = store.state.agents[job.agentUserId]
  if (job.status !== 'queued' || !owner || (job.contextEpoch && job.contextEpoch !== owner.contextEpoch)) return []
  return [{ job, sessionId: owner.sessionId, held: job.held, queueEdit: job.queueEdit }]
})

/** Whether a message the host takes now joins the queue above the composer (`phoneWaits`). A confirmation's answer is
 * not a message the person sends or edits. */
export function phoneInputWaits(store, input, sessionId, running) {
  return input.kind !== 'confirmation' && isPhoneOwnerInput(store, input)
    && phoneWaits({ sessionId, steer: input.steerIfBusy, running, queued: queuedInputs(store) })
}

/** The session's `LifeView` and queue feed from this phone's journal. */
export function phoneAgentLifeView(store, agent) {
  const rows = queuedInputs(store).map(({ job, sessionId }) => ({ sessionId, messageId: phoneMessageId(job), text: job.prompt,
    sentAt: Date.parse(job.createdAt), from: isPhoneOwnerInput(store, job) ? 'owner' : job.route?.kind === 'chat' ? 'chat' : 'session',
    annotations: job.annotations, waits: job.waits, held: job.held, queueEdit: job.queueEdit, inserted: job.inserted }))
  return phoneLifeView({ sessionId: agent.sessionId, archived: agent.status === 'archived', rows })
}

/** Mutate only the verified session's pending jobs; creation times and request identities stay intact. */
export async function changePhoneConversationQueue({ store, agent, action, interrupt, publish }) {
  const queued = Object.values(store.state.jobs).filter(job => job.agentUserId === agent.agentUserId && job.status === 'queued' && (!job.contextEpoch || job.contextEpoch === agent.contextEpoch))
  if (!action || typeof action !== 'object' || !['edit','delete','reorder','send-now'].includes(action.kind)) throw failure('请指定队列操作')
  // `ids`: the queued messages in their new order, among the places they hold now; the others keep theirs.
  const reorder = ids => {
    const byMessage = new Map(queued.map(job => [phoneMessageId(job), job]))
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => !byMessage.has(id))) throw failure(phoneText().queueChanged)
    const moved = ids.map(id => byMessage.get(id)), slots = new Set(moved.map(job => job.id))
    let index = 0
    store.state.jobs = Object.fromEntries(Object.entries(store.state.jobs).map(([id, job]) => slots.has(id) ? [moved[index].id, moved[index++]] : [id, job]))
  }
  if (action.kind === 'reorder') reorder(action.ids)
  else {
    const job = queued.find(job => phoneMessageId(job) === action.id)
    if (!job) throw failure(phoneText().notQueued)
    if (action.kind === 'edit') {
      if (typeof action.text !== 'string' || !action.text.trim()) throw failure(phoneText().queuedEmpty)
      if (CONTEXT_COMMAND.test(action.text)) throw failure(phoneText().commandUnsupported)
      if (action.queueEdit && (typeof action.queueEdit.draftText !== 'string' || typeof action.queueEdit.originalDraftText !== 'string')) throw failure('排队编辑状态无效')
      job.prompt = action.text
      if (action.queueEdit) job.queueEdit = action.queueEdit
      else delete job.queueEdit
    } else if (action.kind === 'delete') {
      job.status = 'cancelled'; job.finishedAt = new Date().toISOString()
    } else if (action.kind === 'send-now') {
      if (job.queueEdit) throw failure(phoneText().queuedEditing)
      delete job.held
      job.inserted = true
      reorder([phoneMessageId(job), ...queued.filter(other => other !== job).map(phoneMessageId)])
      await interrupt?.(agent)
    } else throw failure('不支持这个队列操作')
  }
  await store.save()
  publish()
  return null
}
