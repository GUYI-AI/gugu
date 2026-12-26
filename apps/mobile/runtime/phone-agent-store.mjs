import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { upgradeStoredTurnFiles } from '../../../packages/core/src/shared/ui/fileLinkLines.ts'
import { admitPhonePersonalInput } from './phone-conversation-publications.mjs'
import { enterAttention } from './phone-attention.mjs'
import { confirmationWords, phoneText } from './phone-text.mjs'

export function uuid(value, label = 'id') {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new Error(`${label} must be a UUID`)
  return value
}

export function stableId(...parts) {
  const hex = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * A confirmation job used to keep the model's instruction as the person's words, and its record shows it with the
 * result. Its words are what the person answered; the record shows those in its place.
 */
function upgradeStoredConfirmations(state) {
  for (const job of Object.values(state.jobs)) {
    const asked = job.kind === 'confirmation' ? /^The owner (?:approved|cancelled) this phone action on the task page: /.exec(job.prompt) : null
    if (!asked) continue
    job.prompt = confirmationWords(job.confirmationDecision, job.prompt.slice(asked[0].length))
    const agent = state.agents[job.agentUserId]
    if (agent && job.inputRecordId) (agent.fileInputs ??= {})[job.inputRecordId] = { text: job.prompt }
  }
}

/** One owner-scoped journal. Admission is durable before the cloud read receipt advances. */
/**
 * A journal written before files were linked in the words keeps the files a person sent beside their words: a job's
 * `files`, and an input record's (`agent.fileInputs`). Read as one written today (`upgradeStoredTurnFiles`): the words
 * gain the files' link lines and `files` goes, so the next save stores today's shape.
 */
function upgradeStoredFiles(state) {
  for (const job of Object.values(state.jobs)) {
    if (!('files' in job)) continue
    job.prompt = upgradeStoredTurnFiles({ text: job.prompt ?? '', files: job.files }).text
    delete job.files
  }
  for (const agent of Object.values(state.agents)) {
    for (const [record, input] of Object.entries(agent.fileInputs ?? {})) {
      if ('files' in input) agent.fileInputs[record] = upgradeStoredTurnFiles(input)
    }
  }
}

export async function openPhoneAgentStore(root, ownerId) {
  uuid(ownerId, 'ownerId')
  if (!root) throw new Error('GUGU_AGENT_HOME is not configured')
  const directory = join(root, 'hosts', ownerId)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, 'host.json')
  let state
  try { state = JSON.parse(await readFile(path, 'utf8')) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    state = { version: 1, ownerId, agents: {}, jobs: {}, outbox: {}, requests: {}, leases: {} }
  }
  if (state.version !== 1 || state.ownerId !== ownerId) throw new Error('phone host journal owner or version mismatch')
  state.artifacts ??= {}
  state.fileOutbox ??= {}
  state.conversationOutbox ??= {}
  let writing = Promise.resolve()
  const save = () => {
    const serialized = JSON.stringify(state)
    writing = writing.catch(() => undefined).then(async () => {
      const temporary = `${path}.${randomUUID()}.tmp`
      await writeFile(temporary, serialized, { mode: 0o600 })
      await rename(temporary, path)
    })
    return writing
  }
  // A process that died during a tool call cannot know whether that call took effect.
  // Retain that interrupted turn and never automatically replay its side effects.
  for (const job of Object.values(state.jobs)) {
    if (job.status === 'running') {
      job.status = 'interrupted'
      job.finishedAt = new Date().toISOString()
      job.error = phoneText().interrupted
      const agent = state.agents[job.agentUserId]
      if (agent) { enterAttention(state, agent, 'error'); agent.lastError = job.error }
    }
  }
  for (const job of Object.values(state.jobs)) if (job.status === 'interrupted' && !job.finishedAt) job.finishedAt = new Date().toISOString()
  upgradeStoredFiles(state)
  upgradeStoredConfirmations(state)
  await save()
  return { directory, state, save, flush: () => writing }
}

/** New inbox jobs belong to a recipient/source pair. Keep an already admitted legacy
 * chat job at its original ID so upgrading cannot replay a completed or interrupted turn. */
export function phoneInboxJobId(store, agentUserId, sourceMessageId) {
  uuid(agentUserId, 'agentUserId')
  uuid(sourceMessageId, 'sourceMessageId')
  const legacy = store.state.jobs[sourceMessageId]
  if (legacy?.agentUserId === agentUserId && legacy.route?.kind === 'chat' && legacy.route.sourceMessageId === sourceMessageId) return sourceMessageId
  return stableId('phone-inbox', agentUserId, sourceMessageId)
}

export async function admitPhoneJob(store, input, personalContext) {
  uuid(input.id, 'job id')
  uuid(input.agentUserId, 'agentUserId')
  let job = store.state.jobs[input.id]
  if (job && job.agentUserId !== input.agentUserId) throw new Error('phone job id belongs to another agent')
  if (!job) {
    job = { ...input, status: 'queued', createdAt: new Date().toISOString() }
    if (personalContext) admitPhonePersonalInput(store, job, personalContext)
  }
  store.state.jobs[input.id] = job
  // A prior save may have failed after admission entered memory. A duplicate is acknowledged
  // only after this save succeeds, without replacing or requeueing the original job.
  await store.save()
  return job
}
