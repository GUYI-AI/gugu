/**
 * @@@refused-call-loop - a model can send the same refused tool call again and again (gugu-dev#3034: 100 identical
 * message_send calls in 9 minutes). The phone runs one turn at a time, so such a turn holds every agent on the phone.
 * The third consecutive refusal of a byte-identical call (opencode's doom_loop threshold, which desktop's opencode-family
 * agents already run under) ends the turn as failed, and the host says so in the chat as any failed turn.
 */
export const REFUSED_CALL_LIMIT = 3

const errorText = (result) => (Array.isArray(result?.content) ? result.content.filter((block) => block?.type === 'text').map((block) => block.text).join(' ') : '').trim()

/** Feed it the agent's events; it calls `stop(reason)` once, when the limit is reached. */
export function createRefusedCallGuard(stop) {
  const calls = new Map()
  let last = null, count = 0, stopped = false
  return (event) => {
    if (event.type === 'tool_execution_start') calls.set(event.toolCallId, JSON.stringify([event.toolName, event.args]))
    if (event.type !== 'tool_execution_end') return
    const key = calls.get(event.toolCallId)
    calls.delete(event.toolCallId)
    if (!event.isError || key === undefined) { last = null; count = 0; return }
    count = key === last ? count + 1 : 1
    last = key
    if (count < REFUSED_CALL_LIMIT || stopped) return
    stopped = true
    stop(`Stopped: ${event.toolName} was refused ${count} times in a row with the same arguments. Last refusal: ${errorText(event.result) || 'no text'}`)
  }
}
