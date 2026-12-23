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
import { getAgentPresenceSnapshot } from '../../../lib/agentPresenceStore'
import { fetchPlatformModelCatalog, fetchSessionCreateModels, platformProtocolForAgentType, readAgentModelSelection, setAgentModelSelection } from '../../../lib/agentModelSelection'
import { agentModelSelection } from '../../../lib/agentModelReplicas'

export type BatchModelAgent = { id: string; name: string; deviceId: string; local: boolean }
export type BatchModelChoice = { id: string; name: string; tag?: string; selection: AgentModelSelection }
type AgentChoices = { agent: BatchModelAgent; agentType: AgentType; choices: BatchModelChoice[] }
export type BatchModelGroup = { agentType: AgentType; agents: BatchModelAgent[]; choices: BatchModelChoice[] }
export type BatchModelMenuData = { groups: BatchModelGroup[]; unread: BatchModelAgent[] }

async function agentChoices(agent: BatchModelAgent): Promise<AgentChoices> {
  const agentType = getAgentPresenceSnapshot(agent.id)?.payload?.agentType
  if (!agentType || !isAgentType(agentType)) throw new Error('agent engine unknown')
  const engine = engineIdForAgentType(agentType)
  if (!engine) throw new Error('agent engine has no model list')
  const protocol = platformProtocolForAgentType(agentType)
  const [harness, catalog] = await Promise.all([
    fetchSessionCreateModels(agent.deviceId, engine, 'general', null, agent.local ? 'local' : 'machine'),
    protocol ? fetchPlatformModelCatalog() : Promise.resolve([]),
  ])
  const own: Record<string, ComposerModelOption> = {}
  if (harness.harnessState === 'ready') {
    for (const model of harness.models) {
      if (model.source === 'harness') own[model.id] = { name: model.name,
        ...(model.subscription ? { subscription: true, tag: model.description } : { description: model.description }) }
    }
  }
  const listed = catalog.filter((model) => model.enabled && !!protocol && model.protocols.includes(protocol))
    .map((model) => ({ ...model, creditMultiplier: model.creditMultiplier ?? null, contextWindow: model.contextWindow ?? null }))
  const options = assembleComposerModelOptions(own, listed, engine) ?? own
  const choices = Object.entries(options).map(([id, option]): BatchModelChoice => {
    const chosen = composerModelSelection(id)
    const selection: AgentModelSelection = chosen.source === 'own'
      ? { source: 'byok', modelId: chosen.modelId }
      : { source: 'platform', protocol: protocol!, modelId: chosen.modelId }
    return { id, name: option.name, ...(option.tag ? { tag: option.tag } : {}), selection }
  })
  return { agent, agentType, choices }
}

/** One group per harness, holding only the models every agent of the group can take. */
export async function readBatchModelMenu(agents: readonly BatchModelAgent[]): Promise<BatchModelMenuData> {
  const results = await Promise.allSettled(agents.map(agentChoices))
  const groups = new Map<AgentType, BatchModelGroup>()
  const unread: BatchModelAgent[] = []
  results.forEach((result, index) => {
    if (result.status === 'rejected') return void unread.push(agents[index]!)
    const { agent, agentType, choices } = result.value
    const group = groups.get(agentType)
    if (!group) return void groups.set(agentType, { agentType, agents: [agent], choices })
    const offered = new Set(choices.map((choice) => choice.id))
    group.agents.push(agent)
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
