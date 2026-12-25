// DO NOT WAIT FOR A TOOL CALL OR TURN END TO WRITE A GROUP OR TOPIC READ RECEIPT.
// FOR HUMAN DMS ON ACP, THE 'accepted' RECEIPT CONFIRMS ADMISSION. THE HOST CALLS `markInboxRowsRead`,
// WHICH REACHES `markAgentDeliveredMessageRead` THROUGH `advanceCursor` FOR CHAT MESSAGES.
// `settleInboxRowsOnCursor` ALSO USES THIS WRITE TO PREVENT REDELIVERY AFTER AN UNKNOWN OUTCOME OR DISCARD.
// A READ RECEIPT ALONE DOES NOT PROVE THE ENGINE RECEIVED THE MESSAGE.
import { createBearerSupabaseClient } from '../../cloud/bearerSupabaseClient'

export interface AgentDeliveredMessageRead {
  chatId: string
  messageId: string
  agentUserId: string
}

/**
 * @@@delivered-read-eager — `identity.mark_read_on_deliver` RECORDS THE INDIVIDUAL RECEIPT IN
 * `chat.message_deliveries` EVEN WHEN THE AGENT'S `chat_members.last_read_seq` CANNOT ADVANCE.
 * AN EARLIER UNREAD MESSAGE THAT WOKE THE AGENT OR WAS REFUSED FOR IT CAN HOLD THAT WATERMARK BACK.
 *
 * A transient RPC failure throws to the caller, which records the accepted delivery as unsettled while
 * preserving chat order. The caller supplies the same live owner token that pulled the row; reading a
 * second token from the runtime-session sidecar here would let a stale snapshot strand the cursor.
 */
export async function markAgentDeliveredMessageRead(
  input: AgentDeliveredMessageRead,
  options: {
    /** The live owner token used by the pull that admitted this message. */
    accessToken: string
    /** Injectable so the eager mark is unit-testable without a live RPC. */
    markRead?: (input: AgentDeliveredMessageRead) => Promise<void> | void
  }
): Promise<void> {
  const markRead = options.markRead ?? defaultMarkRead(options.accessToken)
  await markRead(input)
}

function defaultMarkRead(
  accessToken: string,
): (input: AgentDeliveredMessageRead) => Promise<void> {
  const client = createBearerSupabaseClient(accessToken, 'identity') as unknown as {
    rpc(
      fn: 'mark_read_on_deliver',
      args: Record<string, unknown>
    ): PromiseLike<{ error: { message: string } | null; status: number }>
  }
  return async (input) => {
    const { error, status } = await client.rpc('mark_read_on_deliver', {
      p_chat_id: input.chatId,
      p_message_id: input.messageId,
      p_user_id: input.agentUserId
    })
    // The HTTP status travels with the error (0: no answer at all): the reader retries only that or a 5xx (agentInboxReader).
    if (error) throw Object.assign(new Error(error.message), { status })
  }
}
