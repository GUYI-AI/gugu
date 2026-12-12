import type { SessionpageSessionRespondRequest, SessionpageSessionRespondResult } from '@gugu/session-core/session-record/contract'

type RemoteQuestionResponder = (deviceId: string, input: SessionpageSessionRespondRequest) => Promise<SessionpageSessionRespondResult>

// A question card from a session on another machine is answered over that machine's session page link
// (components/session-watch/sessionpage-rpc). That module reaches the chat service, whose message writer starts the answer,
// so the answer must not import it back: sessionpage-rpc registers its responder here when it is evaluated. Both renderer
// entries (main.tsx, session/renderer/embedded.tsx) reach it through static imports only, so it is registered before any
// reply can be sent.
let responder: RemoteQuestionResponder | null = null

export function registerRemoteQuestionResponder(next: RemoteQuestionResponder): void {
  responder = next
}

export function remoteQuestionResponder(): RemoteQuestionResponder {
  if (!responder) throw new Error('The remote question responder is not registered')
  return responder
}
