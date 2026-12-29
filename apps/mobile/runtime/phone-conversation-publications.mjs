import { randomUUID } from 'node:crypto'
import { isServerRefusal } from '../../../packages/core/src/shared/serverRefusal.ts'

/** The owner's own words, typed on a page: not a delivery from another agent or chat. */
export const isPhoneOwnerInput = (store, job) => job.route?.kind === 'task' && job.route.personalAdmission === 'owner-input' && job.route.senderUserId === store.state.ownerId
const visibleContent = content => Array.isArray(content) && content.some(block => block?.type === 'image' || (block?.type === 'text' && block.text?.trim()))

// Called only at live admission, never while opening a journal or reading a transcript.
// The caller saves message + publication together before acknowledging or making an RPC.
function admitMessage(store, job, agent, deviceId, key, message) {
  const messages = job.personalMessages ??= {}
  if (messages[key]) return messages[key]
  if (!deviceId || !agent?.sessionId || !agent.chatId || agent.agentUserId !== job.agentUserId) throw new Error('personal publication requires its phone Agent and DM binding')
  const entry = { id: randomUUID(), deviceId, agentUserId: agent.agentUserId, sessionId: agent.sessionId, chatId: agent.chatId, occurredAt: message.occurredAt }
  if (!Number.isFinite(Date.parse(entry.occurredAt))) throw new Error('personal publication requires the original message time')
  messages[key] = { ...message, publicationId: entry.id, aliases: [] }
  const outbox = store.state.conversationOutbox ??= {}
  outbox[entry.id] = { ...entry, status: 'pending', role: message.role, jobId: job.id }
  return messages[key]
}

export function admitPhonePersonalInput(store, job, { agent, deviceId }) {
  if (!isPhoneOwnerInput(store, job)) return
  admitMessage(store, job, agent, deviceId, 'input', { role: 'user', text: job.prompt, occurredAt: job.createdAt })
}

/** IM and native delivery of one explicit owner notice share this admitted UUID. */
export function recordPhoneOwnerNotice(store, job, agent, deviceId, callId, text) {
  return admitMessage(store, job, agent, deviceId, `notice:${callId}`, {
    role: 'assistant', content: [{ type: 'text', text }], occurredAt: new Date().toISOString(),
  })
}

/** A completed live message is the first durable reply content in the host journal. Its
 * publication UUID is independent of the runtime counter and later Pi record aliases. */
export function recordPhonePersonalReply(store, job, agent, deviceId, event) {
  if (!isPhoneOwnerInput(store, job) || job.status !== 'running') return false
  if (event.kind === 'complete' && visibleContent(event.content)) {
    if (typeof event.id !== 'string' || !event.id) throw new Error('live reply has no message identity')
    const occurredAt = new Date(event.at).toISOString()
    admitMessage(store, job, agent, deviceId, event.id, { role: 'assistant', content: structuredClone(event.content.filter(block => block.type === 'text' || block.type === 'image')), occurredAt })
    return true
  }
  if (event.kind === 'committed') {
    const message = job.personalMessages?.[event.id === `phone-input:${job.id}` ? 'input' : event.id]
    if (message && typeof event.recordId === 'string' && !message.aliases.includes(event.recordId)) { message.aliases.push(event.recordId); return true }
  }
  return false
}

function checkReceipt(receipt, chatId) {
  if (receipt?.chat_id !== chatId || typeof receipt.already !== 'boolean' || typeof receipt.account_revision !== 'string' || !/^(0|[1-9][0-9]*)$/.test(receipt.account_revision)) throw new Error('invalid personal conversation publication receipt')
}

/** A separate queue from message_send: only metadata is published, never transcript bodies.
 * Save again before every request, including recovery from an earlier failed admission save. */
export function createPhoneConversationPublisher({ store, deviceId, cloud, isReady, authorize, warn, published = () => {}, retryMs = 30_000 }) {
  let closed = false, flight = null, rerun = false, timer = null
  const current = () => !closed && isReady()
  // A later identity must never inherit an earlier publication, even after a restart.
  let refused = new Set()
  const bound = entry => {
    const agent = store.state.agents[entry.agentUserId]
    return !refused.has(entry.id) && agent?.ownerId === store.state.ownerId && agent.deviceId === deviceId && entry.deviceId === deviceId
      && agent.agentUserId === entry.agentUserId && agent.sessionId === entry.sessionId && agent.chatId === entry.chatId
      && !agent.removedIdentity && !agent.ownershipError && agent.status !== 'archived'
  }
  const retry = () => {
    if (closed || timer) return
    timer = setTimeout(() => { timer = null; void publisher.kick() }, retryMs)
    timer.unref?.()
  }
  const run = async () => {
    const attempted = new Set()
    do {
      rerun = false
      for (const entry of Object.values(store.state.conversationOutbox ?? {})) {
        if (!current()) return
        if (entry.status !== 'pending' || attempted.has(entry.id) || !bound(entry)) continue
        const generation = refused
        attempted.add(entry.id)
        try {
          await store.save()
          if (!current()) return
          if (entry.role === 'assistant') {
            const job = store.state.jobs[entry.jobId]
            if (!job) throw new Error('personal reply publication has no durable message job')
            await authorize(job.usedGroups ?? [], { sessionId: entry.sessionId, permissionRequirements: job.permissionRequirements })
          }
          if (!current()) return
          if (!bound(entry)) continue
          const receipt = await cloud.rpc('chat', 'publish_native_conversation_message', {
            p_device_id: entry.deviceId, p_agent_user_id: entry.agentUserId, p_session_id: entry.sessionId,
            p_message_id: entry.id, p_chat_id: entry.chatId, p_occurred_at: entry.occurredAt,
          })
          checkReceipt(receipt, entry.chatId)
          entry.status = 'published'; entry.receipt = receipt; delete entry.errorCode
          await store.save()
          await published(receipt)
        } catch (error) {
          entry.status = 'pending'
          delete entry.receipt
          entry.errorCode = error.code ?? 'publication_unavailable'
          warn({ code: entry.errorCode, messageId: entry.id })
          // A refusal is not asked again on a timer, only after the next sign-in renewal (identityChanged) or restart.
          if (isServerRefusal(error) && generation === refused) refused.add(entry.id)
          else retry()
          // A revoked/removed Agent must not block another task's later real message.
          // Each pending item is attempted at most once in this pump invocation.
        }
      }
    } while (rerun && current())
  }
  const publisher = {
    identityChanged() { refused = new Set() },
    kick() {
      if (!current()) return Promise.resolve()
      if (flight) { rerun = true; return flight }
      clearTimeout(timer); timer = null
      flight = run().finally(() => { flight = null; if (rerun && !timer && current()) void publisher.kick() })
      return flight
    },
    close() { closed = true; clearTimeout(timer); timer = null; return flight ?? Promise.resolve() },
  }
  return publisher
}
