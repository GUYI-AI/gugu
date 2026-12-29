/**
 * Changing the model of several agents at once: the models each one can take, read the way its own model page reads them
 * (its harness's own list from the machine that runs it, and the platform catalog for its protocol), and the same cloud
 * write. The listing and read-back handling follow the batch panel proposed in #6150.
 */
import { engineIdForAgentType, type AgentModelSelection } from '@gugu/core/shared/agentModelSelection'
import { isAgentType } from '@gugu/core/shared/enums/agentTypeModels'
import type { AgentType } from '@gugu/core/shared/types/chat'
import type { ComposerModelOption } from '@gugu/session-ui/react/components'
import { assembleComposerModelOptions, composerModelSelection } from '@/session/renderer/features/sessions/session-config/use-composer-model-options'
import { ownModelTag } from '@/session/renderer/features/sessions/session-config/custom-model-options'
import { getAgentPresenceSnapshot, subscribeAgentPresence } from '../../../lib/agentPresenceStore'
import { fetchPlatformModelCatalog, fetchSessionCreateModels, platformProtocolForAgentType, readAgentModelSelection, setAgentModelSelection, type SessionCreateVia } from '../../../lib/agentModelSelection'
import { agentModelSelection } from '../../../lib/agentModelReplicas'

export type BatchModelAgent = { id: string; name: string; deviceId: string; via: SessionCreateVia }
export type BatchModelChoice = { id: string; name: string; tag?: string; selection: AgentModelSelection }
type AgentChoices = { agent: BatchModelAgent; agentType: AgentType; choices: BatchModelChoice[]; signedOut: boolean }
/** `signedOut`: the agents whose harness is not signed in on their machine, said when the group has nothing to pick. */
type BatchModelGroup = { agentType: AgentType; agents: BatchModelAgent[]; choices: BatchModelChoice[]; signedOut: BatchModelAgent[] }
export type BatchModelMenuData = { groups: BatchModelGroup[]; unread: BatchModelAgent[] }

/** One opening's reads: a machine's list once per harness, the platform catalog once, however many agents ask. */
function openingReads() {
  const harnesses = new Map<string, ReturnType<typeof fetchSessionCreateModels>>()
  let catalog: ReturnType<typeof fetchPlatformModelCatalog> | undefined
  return {
    harness(agent: BatchModelAgent, engine: Parameters<typeof fetchSessionCreateModels>[1]) {
      const key = `${agent.deviceId}\n${engine}`
      const read = harnesses.get(key) ?? fetchSessionCreateModels(agent.deviceId, engine, 'general', null, agent.via)
      harnesses.set(key, read)
      return read
    },
    catalog: () => (catalog ??= fetchPlatformModelCatalog()),
  }
}

// Select All includes rows outside the mounted window. Share the presence store's batched read, even
// when the menu opens before its first answer. A missing answer must not hold the other agents forever.
function firstAgentType(id: string) {
  return new Promise<AgentType | null | undefined>((resolve) => {
    const finish = (type?: AgentType | null) => {
      clearTimeout(timer)
      stop()
      resolve(type)
    }
    const timer = setTimeout(() => finish(getAgentPresenceSnapshot(id)?.payload?.agentType), 5_000)
    const stop = subscribeAgentPresence(id, ({ payload, error }) => {
      if (payload || error) finish(payload?.agentType)
    })
  })
}

async function agentChoices(agent: BatchModelAgent, reads: ReturnType<typeof openingReads>): Promise<AgentChoices> {
  const agentType = getAgentPresenceSnapshot(agent.id)?.payload?.agentType ?? await firstAgentType(agent.id)
  if (!agentType || !isAgentType(agentType)) throw new Error('agent type unknown')
  const engine = engineIdForAgentType(agentType)
  if (!engine) throw new Error('agent type has no model list')
  const protocol = platformProtocolForAgentType(agentType)
  const [harness, catalog] = await Promise.all([reads.harness(agent, engine), protocol ? reads.catalog() : Promise.resolve([])])
  const own: Record<string, ComposerModelOption> = {}
  if (harness.harnessState === 'ready') {
    for (const model of harness.models) {
      if (model.source === 'harness') own[model.id] = { name: model.name,
        ...(model.subscription ? { subscription: true, tag: model.description } : { description: model.description }) }
    }
  }
  const listed = catalog.filter((model) => model.enabled && !!protocol && model.protocols.includes(protocol))
    .map((model) => ({ ...model, creditMultiplier: model.creditMultiplier ?? null, contextWindow: model.contextWindow ?? null }))
  // The same rows as the agent's own picker: tagged by whose sign-in pays, without the hidden alias of a placeholder
  // `default` row, which would show a model's name twice.
  const options = assembleComposerModelOptions(own, listed, engine, undefined, undefined, ownModelTag(engine)) ?? own
  const offered = Object.entries(options).filter(([, option]) => !option.hiddenFromPicker)
  const choices = offered.map(([id, option]): BatchModelChoice => {
    const chosen = composerModelSelection(id)
    const selection: AgentModelSelection = chosen.source === 'own'
      ? { source: 'byok', modelId: chosen.modelId }
      : { source: 'platform', protocol: protocol!, modelId: chosen.modelId }
    return { id, name: option.name, ...(option.tag ? { tag: option.tag } : {}), selection }
  })
  return { agent, agentType, choices, signedOut: harness.harnessState === 'auth-required' }
}

/** One group per harness, holding only the models every agent of the group can take. */
export async function readBatchModelMenu(agents: readonly BatchModelAgent[]): Promise<BatchModelMenuData> {
  const reads = openingReads()
  const results = await Promise.allSettled(agents.map((agent) => agentChoices(agent, reads)))
  const groups = new Map<AgentType, BatchModelGroup>()
  const unread: BatchModelAgent[] = []
  results.forEach((result, index) => {
    if (result.status === 'rejected') return void unread.push(agents[index]!)
    const { agent, agentType, choices, signedOut } = result.value
    const group = groups.get(agentType)
    if (!group) return void groups.set(agentType, { agentType, agents: [agent], choices, signedOut: signedOut ? [agent] : [] })
    const offered = new Set(choices.map((choice) => choice.id))
    group.agents.push(agent)
    if (signedOut) group.signedOut.push(agent)
    group.choices = group.choices.filter((choice) => offered.has(choice.id))
  })
  return { groups: [...groups.values()], unread }
}

/** Sets one model on each agent of a group; returns those the write did not reach, with what was said. */
export async function setBatchModel(agents: readonly BatchModelAgent[], selection: AgentModelSelection): Promise<{ agent: BatchModelAgent; error: unknown }[]> {
  const failed: { agent: BatchModelAgent; error: unknown }[] = []
  await Promise.all(agents.map(async (agent) => {
    try {
      const shown = agentModelSelection.at(agent.id)
      const result = await setAgentModelSelection(agent.id, selection)
      shown.set(await readAgentModelSelection(agent.id))
      if (!result.ok) failed.push({ agent, error: result.error })
    } catch (error) {
      failed.push({ agent, error })
    }
  }))
  return failed
}
