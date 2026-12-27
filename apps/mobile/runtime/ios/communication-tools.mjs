const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const string = { type: 'string' }
/** A message of chat_id, written as the desktop tools take it (idPrefix.ts). */
const messageRef = (what) => ({ type: 'string', description: `${what}: its msg: id, its first 8+ characters, or #<seq>.` })
const chat = { chat_id: { type: 'string', description: 'The chat UUID from the original delivery, or a group number you have looked up.' } }
const definitions = [
  ['profile_whoami', "Reads this local Agent's real identity.", object({})],
  ['message_conversations', 'Reads the chats visible to this Agent.', object({})],
  ['message_rules', "Reads the chat's current group rules.", object(chat, ['chat_id'])],
  ['message_members', 'Reads the chat members visible to this Agent and their addressable identities.', object(chat, ['chat_id'])],
  ['message_history', "Reads chat or topic messages within this Agent's visibility.", object({ ...chat,
    limit: { type: 'integer', minimum: 1, maximum: 100 }, before_seq: { type: 'integer' } }, ['chat_id'])],
  ['message_send', 'Sends the result back to the original chat. Keep the original message as the reply source; in a group, name the recipients explicitly; a whisper stays private. A retry of the same send keeps the same content and target.', object({ ...chat,
    text: string, to_user_ids: { type: 'array', items: string }, reply_to_message_id: messageRef('The message this replies to, in chat_id'), whisper: { type: 'boolean', description: 'Only you and one recipient see it. Whisper replies inherit privacy; false explicitly publishes.' },
  }, ['chat_id', 'text'])],
]
export const communicationToolNames = Object.freeze(definitions.map(([name]) => name))

/** Descriptions and schemas carry no native credentials or selected identity. */
export function communicationTools(invoke) {
  return definitions.map(([name, description, parameters]) => ({ name, description, parameters,
    execute: async (toolCallId, args, signal) => {
      let result
      try { result = await invoke(name, args, toolCallId, signal) }
      catch (error) { result = { ok: false, code: error.code ?? 'communication_failed', message: error.message } }
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result, ...(result.ok === true ? {} : { isError: true }) }
    },
  }))
}
