import type { makeChatClient } from '../supabase'

// @@@first-turn-lands-once - a first turn the engine has not taken yet is landed again by every later start of its
// session, under its one message id. Only the first of them writes the message: by a later one the agent's name or
// picture, this machine's label or the queued words may differ, and the server refuses one id saying two things.
export async function isFirstTurnMessageLanded(
  chat: ReturnType<typeof makeChatClient>, sessionId: string, messageId: string,
): Promise<boolean> {
  const { data, error } = await chat.from('messages').select('id').eq('id', messageId).maybeSingle()
  if (error) throw new Error(`First turn of ${sessionId}: read message ${messageId}: ${error.message}`)
  return data !== null
}
