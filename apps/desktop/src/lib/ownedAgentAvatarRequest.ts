// @@@owned-agent-avatar-request — an owned agent's face changed from wherever it is clicked (OwnedAgentAvatar), the session
// page's cards included. The session page is another bundle in the same document: no AuthContext, no signed-in client of its
// own. So the change is asked of the shell over one window event and the shell's contacts store makes it (its signed-in
// client, its identity cache) — the one writer. Nobody to answer (a page without the shell) is a failure, ❌ a silent no-op.

export type OwnedAgentAvatarChange = { agentId: string; file: File | null }
type Request = OwnedAgentAvatarChange & { answered: boolean; done: Promise<void> | null }

const EVENT = '__owned_agent_avatar_change'

/** Upload `file` as the agent's face, or (`null`) go back to the default one. */
export function requestOwnedAgentAvatarChange(change: OwnedAgentAvatarChange): Promise<void> {
  const request: Request = { ...change, answered: false, done: null }
  window.dispatchEvent(new CustomEvent<Request>(EVENT, { detail: request }))
  if (!request.answered || !request.done) return Promise.reject(new Error('Changing an agent avatar is not available here'))
  return request.done
}

/** The shell's side: `change` makes the write; one handler at a time. */
export function answerOwnedAgentAvatarChanges(change: (request: OwnedAgentAvatarChange) => Promise<void>): () => void {
  const listener = (event: Event) => {
    const request = (event as CustomEvent<Request>).detail
    if (request.answered) return
    request.answered = true
    request.done = change({ agentId: request.agentId, file: request.file })
  }
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}
