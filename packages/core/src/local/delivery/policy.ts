import type { AgentInboxSource } from '../agent/agentInboxReader'

const DELIVERY_POLICY = {
  local: { whenBusy: 'now', origin: undefined },
  room: { whenBusy: 'now', origin: 'communication' },
  app: { whenBusy: 'now', origin: 'communication' },
  agentDm: { whenBusy: 'now', origin: 'communication' },
  ownerDm: { whenBusy: 'wait', origin: 'manual' },
} as const

/** Only a batch made entirely of human DMs waits. Explicit sender choices take precedence. */
export function deliveryPolicy(sources: readonly AgentInboxSource[]) {
  if (!sources.length) return DELIVERY_POLICY.local
  if (sources.every(({ row }) => row.app)) return DELIVERY_POLICY.app
  if (sources.some(({ row }) => row.chatKind !== 'dm')) return DELIVERY_POLICY.room
  return sources.every(({ row }) => row.senderUserId && !row.app && !row.viaWebhook && row.senderType !== 'agent')
    ? DELIVERY_POLICY.ownerDm : DELIVERY_POLICY.agentDm
}
