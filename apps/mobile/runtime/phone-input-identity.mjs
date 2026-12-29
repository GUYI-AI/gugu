import { piUserMessageId } from '../../../packages/session-core/src/session-record/sources/pi-jsonl.ts'
import { projectPhoneTaskOutcomes } from './phone-task-outcomes.mjs'

/** Job ids are derived hashes; the original client identity must travel alongside the actual Pi record id. */
export function phoneInputIdentity(turns, jobs, records = {}, endedJobIds = []) {
  const clients = new Map()
  const inputJobs = new Map()
  for (const [recordId, clientMessageId] of Object.entries(records)) clients.set(piUserMessageId(recordId), clientMessageId)
  for (const job of jobs) {
    inputJobs.set(`phone-input:${job.id}`, job.id)
    if (job.inputRecordId) inputJobs.set(piUserMessageId(job.inputRecordId), job.id)
  }
  for (const job of jobs) if (job.clientMessageId) {
    clients.set(`phone-input:${job.id}`, job.clientMessageId)
    if (job.inputRecordId) clients.set(piUserMessageId(job.inputRecordId), job.clientMessageId)
  }
  const identified = turns.map(turn => ({ ...turn, items: turn.items.map(item => {
    const clientMessageId = item.kind === 'message' && item.role === 'user' ? clients.get(item.id.split(':message:').at(-1)) : null
    return clientMessageId ? { ...item, _meta: { ...item._meta, guguClientMessageId: clientMessageId } } : item
  }) }))
  return projectPhoneTaskOutcomes(identified, inputJobs, jobs, endedJobIds)
}
