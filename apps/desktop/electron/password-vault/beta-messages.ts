import { PASSWORD_ASK_OPEN, PASSWORD_ASK_SOURCE, type PasswordRequestView } from '@gugu/core/shared/passwordBetaProtocol'
import { loadAsks } from '../sessionpage/host-api/asks'
import { loadSessionTimelineService } from '../sessionpage/host-api/password-vault-asks'

/** Password fill/save show a session Ask across composer, chat, phone and attention surfaces outside the turn.
 * The vault settles the request; the Ask closes after delivery, and surfaces without the card direct users to it. */
const open = new Map<string, AbortController>()

export async function openPasswordRequest(view: PasswordRequestView): Promise<void> {
  const [{ ask }, { readSessionRow }] = await Promise.all([loadAsks(), loadSessionTimelineService()])
  if (!readSessionRow(view.sessionId)) throw new Error('password_notification_unavailable')
  const controller = new AbortController()
  open.get(view.requestId)?.abort()
  open.set(view.requestId, controller)
  const host = (() => { try { return new URL(view.origin).host } catch { return view.origin } })()
  void ask(view.sessionId, {
    itemId: view.requestId,
    kind: 'permission',
    // What a surface that does not know this source shows; those that do draw the card from the payload.
    title: view.kind === 'save' ? `${view.agentName} asks you to save a credential for ${host}` : `${view.agentName} asks to fill your ${host} credential`,
    ...(view.kind === 'save' && view.hint ? { detail: view.hint } : {}),
    options: [{ optionId: PASSWORD_ASK_OPEN, name: 'Open', kind: 'allow_once' }],
    origin: { source: PASSWORD_ASK_SOURCE, payload: view },
  }, { signal: controller.signal, refuse: () => 'Answer this on the card in the session on a computer' })
    .finally(() => { if (open.get(view.requestId) === controller) open.delete(view.requestId) })
}

/** The request has its outcome (or ended): its Ask leaves every surface. */
export function endPasswordRequest(requestId: string): void {
  open.get(requestId)?.abort()
}
