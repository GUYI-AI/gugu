// @@@server-answer - what a typed server last answered to capabilities(), kept on the device. A start on that server
// draws from it until the server answers again, instead of from what an unanswered one would look like. The page writes
// it, and so do the two hosts that bring it along when the app moves to a server: the desktop preload and the phone's
// connect. The built-in server keeps none. No imports: the preload is one of its users.
export const SERVER_ANSWER_KEY = 'gugu.server-answer'

/** As the server sent it: JSON, so it can be handed between processes. */
export interface ServerAnswer { release: string; capabilities: string[] }

export function keepServerAnswer(storage: Pick<Storage, 'setItem'>, url: string, { release, capabilities }: ServerAnswer): void {
  storage.setItem(SERVER_ANSWER_KEY, JSON.stringify({ url, release, capabilities }))
}

export function keptServerAnswer(storage: Pick<Storage, 'getItem'>, url: string): ServerAnswer | null {
  const text = storage.getItem(SERVER_ANSWER_KEY)
  if (!text) return null
  const kept = JSON.parse(text) as ServerAnswer & { url: string }
  return kept.url === url ? { release: kept.release, capabilities: kept.capabilities } : null
}
