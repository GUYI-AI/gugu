// THIS IS THE ONE PLACE THAT SAYS, PER SOURCE, WHETHER A ROW GOES IN WHILE THE AGENT WORKS. NOT THE ENVELOPE'S TEXT, NOT A
// SECOND COPY SOMEWHERE "FOR CONVENIENCE". IF YOU ARE ABOUT TO PARSE A MESSAGE TO FIND OUT WHERE IT CAME FROM, STOP AND
// READ THE ROW'S OWN FACTS HERE INSTEAD.
//
// AND READ STATE IS NOT IN THIS TABLE, ON PURPOSE: A MESSAGE IS READ WHEN THE RUNNING ENGINE'S INPUT CHANNEL TOOK IT
// (THE SESSION'S 'accepted' RECEIPT, receiptEffects IN session-life/step.ts). SAME RULE FOR EVERY SOURCE. IT HAS NOTHING
// TO DO WITH THE DAMN TURN OR A TOOL BOUNDARY, AND NOTHING TO DO WITH whenBusy BELOW.

/** Where a queued row came from, read from the row's own facts (never from its text). */
export type DeliverySource =
  /** A group, topic or thread message. */
  | 'room'
  /** A private chat message an agent, a webhook or Gugu itself sent. */
  | 'agentDm'
  /** The owner's message in their private chat with the agent: that chat shows this session. */
  | 'ownerDm'
  /** An App's inbox row. */
  | 'app'
  /** Typed into the session, or sent session to session: when it goes is the sender's own choice, on the row. */
  | 'local'

/**
 * whenBusy: 'now' goes into the running reply where the harness takes input mid-reply; 'wait' goes once the agent is
 * idle. A sender's explicit choice on the row (queued, sent now, after this turn) still decides before this default.
 */
export const DELIVERY_POLICY: Readonly<Record<DeliverySource, Readonly<{ whenBusy: 'now' | 'wait' }>>> = {
  room: { whenBusy: 'now' },
  agentDm: { whenBusy: 'now' },
  ownerDm: { whenBusy: 'wait' },
  app: { whenBusy: 'now' },
  local: { whenBusy: 'now' },
}

/** The facts of one cloud inbox row that say where it came from. */
export type InboxRowOrigin = Readonly<{
  chatKind: string | null
  senderUserId: string | null
  senderType: string | null
  viaWebhook?: unknown
  app?: unknown
}>

function inboxRowSource(row: InboxRowOrigin): DeliverySource {
  if (row.app) return 'app'
  if (row.chatKind !== 'dm') return 'room'
  // A person: an identity.users sender that is not an agent. A webhook and a Gugu system row have no such sender.
  return row.senderUserId && !row.viaWebhook && row.senderType !== 'agent' ? 'ownerDm' : 'agentDm'
}

/**
 * The source of a queued row from the cloud rows it settles; a row with none was typed or sent session to session.
 * Rows handed over as one are the owner's own message only when every one of them is.
 */
export function deliverySource(rows: readonly InboxRowOrigin[]): DeliverySource {
  if (!rows.length) return 'local'
  const sources = rows.map(inboxRowSource)
  if (sources.every(source => source === 'ownerDm')) return 'ownerDm'
  if (sources.every(source => source === 'app')) return 'app'
  return sources.includes('room') ? 'room' : 'agentDm'
}
