import { REACTIONS } from './reactionCatalog.ts'

export const REACTION_MESSAGE_ADDRESS = /^msg:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
export const REACTION_EMOJIS = REACTIONS.map(entry => entry.emoji)
export const AGENT_REACTION_DESCRIPTION = 'Add or remove one emoji reaction as yourself on a visible, ordinary main-timeline message. Use the full msg: ID; on is true to add, false to remove. Never sends a chat message.'

export function readAgentReaction(value: { reaction_to?: unknown; emoji?: unknown; on?: unknown }) {
  const match = typeof value.reaction_to === 'string' ? REACTION_MESSAGE_ADDRESS.exec(value.reaction_to) : null
  if (!match) throw new Error('reaction_to must be the full msg: address from this chat')
  if (typeof value.emoji !== 'string' || !REACTION_EMOJIS.includes(value.emoji)) throw new Error('Choose one supported reaction emoji')
  if (typeof value.on !== 'boolean') throw new Error('on is required: true to add a reaction, false to remove it')
  return { messageId: match[1]!, emoji: value.emoji, on: value.on }
}

export function reactionReceipt(value: unknown, on: boolean) {
  if (!value || typeof value !== 'object' || !('requested_on' in value) || value.requested_on !== on
    || !('changed' in value) || typeof value.changed !== 'boolean'
    || !('replayed' in value) || typeof value.replayed !== 'boolean') throw new Error('The server did not confirm this reaction')
  return { requested_on: on, changed: value.changed, replayed: value.replayed }
}
