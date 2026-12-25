import { agentInstructionsBlock, instructionsInEffect, readAgentInstructions, recordInstructionsTold, writeAgentInstructions } from '../../../packages/core/src/local/agent/agentInstructions.ts'
import { uuid } from './phone-agent-store.mjs'

/**
 * What the owner writes for a phone agent in its settings: kept in a file as a computer keeps it, in this account's
 * folder, and asked for by the same channels, from this phone's pages or another device.
 */
export function createPhoneInstructions({ directory, agents }) {
  const env = { GUGU_HOME: directory }
  const own = (value) => {
    const id = uuid(value, 'agentUserId')
    if (!agents().some((agent) => agent.agentUserId === id)) throw new Error('This phone does not run that agent')
    return id
  }
  const channels = {
    'agents.readInstructions': async ([agentUserId]) => {
      const id = own(agentUserId)
      const now = await readAgentInstructions(id, env)
      return { ...now, inEffect: instructionsInEffect(id, now) }
    },
    'agents.writeInstructions': ([agentUserId, text, from]) => writeAgentInstructions(own(agentUserId), text, from, env),
    // A phone agent's engine reads no instruction files of its own.
    'agents.instructionFiles': async ([agentUserId]) => { own(agentUserId); return { state: 'ready', project: [], global: [] } },
  }
  return {
    invoke: (channel, args) => Object.hasOwn(channels, channel) ? channels[channel](args).then((value) => ({ value })) : null,
    /** The part of a turn's system prompt they are read in; '' when there are none. */
    async prompt(agentUserId) {
      const now = await readAgentInstructions(agentUserId, env)
      recordInstructionsTold(agentUserId, now.hash)
      const block = agentInstructionsBlock(now, undefined)
      return block ? `\n${block}` : ''
    },
  }
}
