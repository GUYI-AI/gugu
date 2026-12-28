import { randomUUID } from 'node:crypto'
import { createGroupAdmin, NEW_AGENT, orWithoutSandboxRule } from '../../../packages/core/src/cloud/groupAdmin.ts'
import { buildSessionDirectEnvelope, formatDeliveryTimestamp } from '../../../packages/core/src/local/agent/deliveryEnvelope.ts'
import { stableId, uuid } from './phone-agent-store.mjs'
import { phoneLocale, phoneText } from './phone-text.mjs'

const first = (data) => Array.isArray(data) ? data[0] : data
const required = (value, name) => { if (typeof value !== 'string' || !value.trim()) throw new Error(name + ' is required'); return value.trim() }

/** Both native and cloud creation drive this one durable provisioning saga and birth-group contract. */
export function createPhoneProvisioner({ ownerId, cloud, store, deviceId, projectId, root, models, tick, admit, snapshot, publish }) {
  const provisioning = new Map()
  const provisionOnce = async (requestId, action, caller = null, inputDataProof = null) => {
    let request = store.state.requests[requestId]
    try {
      const harness = action.harness ?? 'pi'
      if (harness !== 'pi') throw new Error('This phone offers only pi; pass harness:"pi" explicitly')
      if (action.transport && action.transport !== 'acp') throw new Error('Phone agents offer only general sessions, not terminal sessions')
      if (action.sessionView && action.sessionView !== 'general') throw new Error('Phone agents offer only general sessions')
      if (action.permissionMode || action.effort) throw new Error('Phone agents do not offer permission mode or thinking level choices yet')
      if ((action.projectId && action.projectId !== projectId) || (action.projectPath && action.projectPath !== root) || (action.cwd && action.cwd !== root)) throw new Error('Phone agents can only run in the App\'s private working directory on this phone')
      // A first turn with files: they go into the agent's DM once it exists, and the caller sends the turn (`fileNames`).
      if (action.files !== undefined) throw new Error('A phone agent takes its first turn\'s files once it exists: pass fileNames, then send the turn')
      const fileNames = action.fileNames
      if (fileNames !== undefined && (!Array.isArray(fileNames) || !fileNames.length || fileNames.some((name) => typeof name !== 'string' || !name.trim()))) throw new Error('fileNames must name the first turn\'s files')
      const later = fileNames !== undefined
      const prompt = later && typeof action.prompt === 'string' ? action.prompt.trim() : required(action.prompt, 'prompt')
      const requestedGroup = action.chat_id ?? action.chatId ?? null
      const inputFingerprint = stableId('phone-provision-intent', { prompt, title: action.title ?? action.displayName ?? null, harness, model: action.model ?? caller?.platformModel ?? null, chat: requestedGroup, projectId: action.projectId ?? null, projectPath: action.projectPath ?? null, callerSession: caller?.sessionId ?? null, callerDevice: caller?.deviceId ?? null, ...(later ? { fileNames } : {}) })
      if (request?.inputFingerprint && request.inputFingerprint !== inputFingerprint) throw new Error('One create request cannot change its task, name, group or model; start a new create request')
      if (request?.result) return request.result
      if (!request) {
        let birthGroupChatId = null
        if (requestedGroup) {
          const query = cloud.chat.from('chats').select('id,kind,status')
          const { data, error } = /^\d+$/.test(requestedGroup) ? await query.eq('public_id', Number(requestedGroup)).single() : await query.eq('id', uuid(requestedGroup, 'birth group chat_id')).single()
          if (error) throw new Error(error.message)
          if (!data || data.kind !== 'group' || data.status === 'archived') throw new Error('A new agent can only ask to join an active group chat its owner is in')
          birthGroupChatId = data.id
          // An Agent cannot confirm: where the sandbox rule would have a person asked, nothing is created for it (a phone
          // agent does not run in a sandbox).
          if (caller && (await createGroupAdmin(cloud.chat, caller.agentUserId ?? ownerId).checkInvitePolicy(birthGroupChatId, [NEW_AGENT])).answer !== 'allow') {
            throw new Error('沙盒规则：这个群里有别人，手机上的智能体没有沙盒，要主人在咕咕里亲自添加 / With others in this group, the sandbox rule has your owner add an agent that is not sandboxed, as phone agents are, in Gugu (invite_confirmation_required)')
          }
        }
        const modelId = await models.resolve(action.model ?? caller?.platformModel)
        request = { kind: 'spawn', inputFingerprint, birthGroupChatId, operationId: randomUUID(), provisionId: randomUUID(), displayName: action.title?.trim() || action.displayName?.trim() || phoneText().newAgentName, modelId, prompt, caller, locale: phoneLocale(), ...(later ? { firstTurnLater: true } : {}), ...(inputDataProof ? { inputDataProof: structuredClone(inputDataProof) } : {}), createdAt: new Date().toISOString() }
      }
    } catch (cause) {
      // Only validation before durable admission is safe to edit. A recorded intent, a failed
      // journal save, or any formal provisioning RPC must keep the same id on retry.
      const error = cause instanceof Error ? cause : new Error(String(cause))
      if (!store.state.requests[requestId]) error.code = 'phone_create_rejected'
      throw error
    }
    if (!store.state.requests[requestId]) {
      store.state.requests[requestId] = request
      await store.save()
    }
    // The language of the agent's greeting. The backend refuses a retry whose blueprint differs, so it is the one saved with
    // the request, and a request saved before there was one goes without.
    const member = { provision_id: request.provisionId, member_key: 'single', display_name: request.displayName, agent_type: 'pi', inherit_memory: false, history_import_required: false }
    await cloud.rpc('identity', 'start_agent_provision_operation', { p_operation_id: request.operationId, p_device_id: deviceId, p_blueprint: { kind: 'single', concurrency_limit: 1, members: [member], ...(request.locale ? { locale: request.locale } : {}) }, p_memory_content: null, p_initial_message: null, p_model: `platform:${request.modelId}`, p_effort: null, p_permission_mode: null })
    const readProvision = async () => {
      const { data, error } = await cloud.identity.from('agent_provisions').select('*').eq('id', request.provisionId).single()
      if (error) throw new Error(error.message)
      if (!data) throw new Error('The durable record of this agent creation does not exist; no creation slot was requested')
      return data
    }
    let row = await readProvision()
    if (row.provisioned_agent_user_id && !row.agent_user_id) throw new Error('The agent bound to this creation was removed; a retry cannot recreate its identity')
    if (row.phase === 'queued' || row.phase === 'failed') {
      // The DB grants retries only for an explicitly selected, truly failed member. Reuse
      // its operation, provision and immutable Agent/DM binding, as the desktop saga does.
      const retry = row.phase === 'failed'
      const claimed = await cloud.rpc('identity', 'claim_provision_slots', { p_operation_id: request.operationId, p_limit: 1, p_retry_provision_ids: retry ? [request.provisionId] : null })
      row = (Array.isArray(claimed) ? claimed.find((item) => item.id === request.provisionId) : null) ?? await readProvision()
      if (row.phase !== 'preparing') throw new Error('This agent creation has no runtime slot yet; continue the same creation')
    }
    if (row.phase === 'preparing') row = first(await cloud.rpc('identity', 'prepare_agent_provision', { p_provision_id: row.id, p_operation_id: row.operation_id, p_member_key: row.member_key, p_device_id: row.device_id, p_display_name: row.display_name, p_agent_type: row.agent_type, p_project_path: row.project_path, p_avatar: row.avatar, p_special_focus: row.special_focus, p_initial_message_id: row.initial_message_id ?? null, p_initial_message_text: row.initial_message_text ?? null }))
    if (!row?.agent_user_id || !row.create_command_id) throw new Error('Agent creation returned no identity or device command')
    await tick()
    const { data: command, error: commandError } = await cloud.identity.from('gugu_device_commands').select('status,error').eq('id', row.create_command_id).single()
    if (commandError) throw new Error(commandError.message)
    if (command.status !== 'done' && command.status !== 'error') throw new Error('Phone agent creation has not finished; check session_children before retrying')
    row = first(await cloud.rpc('identity', 'settle_agent_provision_terminal', { p_provision_id: row.id }))
    if (row.phase === 'failed') throw new Error(row.error || 'Phone agent creation failed')
    await cloud.rpc('identity', 'complete_agent_provision', { p_provision_id: row.id })
    const agent = store.state.agents[row.agent_user_id]
    if (!agent) throw new Error('The agent create command finished, but the phone session does not exist')
    if (caller) {
      agent.caller = caller
      agent.knownSessions ??= {}; agent.knownSessions[caller.sessionId] = caller.deviceId
    }
    if (request.birthGroupChatId && !agent.birthGroup) {
      try {
        // The UI acts as the owner; an Agent caller must retain its own group authority. A person creating here was asked
        // about the sandbox rule in the app; a caller Agent cannot confirm, and the database ignores it if it says so.
        const actor = caller?.agentUserId ?? ownerId
        const joined = await orWithoutSandboxRule(() => cloud.identity,
          () => cloud.rpc('chat', 'add_group_agent_v2', { p_chat_id: request.birthGroupChatId, p_agent_user_id: agent.agentUserId, p_message: null, p_as_user_id: actor, p_as_task: true, p_confirmed: !caller }),
          () => cloud.rpc('chat', 'add_group_agent', { p_chat_id: request.birthGroupChatId, p_agent_user_id: agent.agentUserId, p_message: null, p_as_user_id: actor, p_as_task: true }))
        if (!joined || !['joined', 'pending_approval'].includes(joined.status)) throw new Error('The group chat did not confirm the agent as joined or pending approval')
        agent.birthGroup = { chatId: request.birthGroupChatId, status: joined.status }
      } catch (error) { agent.birthGroup = { chatId: request.birthGroupChatId, status: 'failed', error: error.message } }
    }
    await store.save()
    if (request.firstTurnLater) {
      request.result = snapshot(agent)
      await store.save(); publish()
      return request.result
    }
    const id = stableId(request.operationId, 'initial-task')
    const source = caller ?? { sessionId: agent.sessionId, name: '主人', deviceId, agentUserId: ownerId }
    if (caller) await admit({ id, agentUserId: agent.agentUserId, prompt: buildSessionDirectEnvelope({ senderSessionId: source.sessionId, senderTitle: source.name, messageId: id, content: request.prompt, at: formatDeliveryTimestamp(new Date().toISOString()) }), ...(request.inputDataProof ? { inputDataProof: request.inputDataProof } : {}), route: { kind: 'session-direct', caller, sourceMessageId: id } })
    else await admit({ id, agentUserId: agent.agentUserId, prompt: request.prompt, route: { kind: 'task', senderUserId: ownerId, personalAdmission: 'owner-input' } })
    request.result = snapshot(agent)
    await store.save(); publish()
    return request.result
  }
  const provision = async (requestId, action, caller = null, inputDataProof = null) => {
    const key = action.clientRequestId ? `client:${uuid(action.clientRequestId, 'clientRequestId')}` : required(requestId, 'request id')
    const active = provisioning.get(key)
    if (active) {
      // Even concurrent retries must pass the durable intent check before reusing the answer.
      await active
      return provisionOnce(key, action, caller, inputDataProof)
    }
    const operation = provisionOnce(key, action, caller, inputDataProof).finally(() => { provisioning.delete(key) })
    provisioning.set(key, operation)
    return operation
  }

  return provision
}
