import { createBearerSupabaseClient } from '../../cloud/bearerSupabaseClient'

/**
 * The identifiers of one delivered message the agent's engine has just taken.
 */
export interface AgentDeliveredMessageRead {
  chatId: string
  messageId: string
  agentUserId: string
}

/**
 * @@@delivered-read-eager - AN AGENT HAS READ A MESSAGE WHEN ITS ENGINE'S INPUT CHANNEL TOOK IT: THE SESSION'S
 * `accepted` RECEIPT, THEN `markInboxRowsRead`, THEN THIS. THAT IS THE ONLY READ CHAIN. IT DOES NOT WAIT FOR THE TURN,
 * FOR A TOOL CALL OR FOR THE WORKING-STATUS HOOK (#800), AND NOTHING THAT DID NOT REACH THE ENGINE GETS TO CALL THIS
 * JUST TO STOP THE NEXT PULL FROM BRINGING IT BACK. THAT IS A DAMN LIE TO THE SENDER.
 *
 * `mark_read_on_deliver` always records this one message as read by the agent (`chat.message_deliveries`). It moves
 * the agent's `chat_members.last_read_seq` only when no earlier message that woke the agent, or was refused for it,
 * is still unread, so the watermark never claims a message the agent skipped.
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
    ): PromiseLike<{ error: { message: string; code?: string } | null; status: number }>
  }
  return async (input) => {
    const { error, status } = await client.rpc('mark_read_on_deliver', {
      p_chat_id: input.chatId,
      p_message_id: input.messageId,
      p_user_id: input.agentUserId
    })
    // The HTTP status (0: no answer at all) and the SQLSTATE travel with the error: session-life tells a refusal from a
    // failure by them (@@@owed-reads).
    if (error) throw Object.assign(new Error(error.message), { status, code: error.code })
  }
}
