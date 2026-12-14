import { vi } from 'vitest'

/**
 * What the backend answers in this file, by the request's path after /rest/v1/ (`rpc/get_agent_presence_batch`): a value
 * is its rows, a Response (a refusal, a 500) itself. Answered at `fetch`, so the link hears of it as in the product; any
 * other request goes to the network as before.
 */
export function answerRest(answers: Record<string, () => unknown>): void {
  const network = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    const answer = answers[/\/rest\/v1\/([^?]+)/.exec(url)?.[1] ?? '']
    if (!answer) return network(input, init)
    const value = await answer()
    return value instanceof Response ? value : Response.json(value)
  })
}
