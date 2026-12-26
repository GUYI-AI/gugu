import { PASSWORD_ASK_REJECT, PASSWORD_ASK_SOURCE, passwordRunVisible, type PasswordRequestView } from '@gugu/core/shared/passwordBetaProtocol'
import { createLogger } from '../lib/logger'
import { loadAsks } from '../sessionpage/host-api/asks'
import { loadSessionTimelineService } from '../sessionpage/host-api/password-vault-asks'

/** Password fill/save show a session Ask across composer, chat, phone and attention surfaces outside the turn.
 * The vault settles the request and the Ask closes after delivery. A surface without the card offers its one option,
 * 「拒绝」: `reject` turns down this request only (the agent goes on, and reads the outcome as from the card). */
const open = new Map<string, AbortController>()

export async function openPasswordRequest(view: PasswordRequestView, reject: () => Promise<void> | void, unanswered = () => true): Promise<void> {
  const [{ ask }, { readSessionRow }] = await Promise.all([loadAsks(), loadSessionTimelineService()])
  if (!readSessionRow(view.sessionId)) throw new Error('password_notification_unavailable')
  const controller = new AbortController()
  open.get(view.requestId)?.abort()
  open.set(view.requestId, controller)
  const host = (() => { try { return new URL(view.origin).host } catch { return view.origin } })()
  void ask(view.sessionId, {
    itemId: view.requestId,
    kind: 'permission',
    // What a surface that does not know this source shows; those that do word it from the payload.
    title: view.kind === 'run' ? `${view.agentName}: ${passwordRunVisible(view.name, 'words').text}`
      : view.kind === 'save' ? `${view.agentName} asks you to save a credential for ${host}` : `${view.agentName} asks to fill your ${host} credential`,
    ...(view.kind === 'save' && view.hint ? { detail: view.hint } : view.kind === 'run' ? { detail: passwordRunVisible(view.description, 'words').text } : {}),
    options: [{ optionId: PASSWORD_ASK_REJECT, name: 'Deny', kind: 'reject_once' }],
    origin: { source: PASSWORD_ASK_SOURCE, payload: view },
  }, { signal: controller.signal, refuse: answer => answer.optionId !== PASSWORD_ASK_REJECT ? 'Answer this on the card in the session on a computer'
    // Allowed and still running: a refusal now would be recorded and change nothing.
    : unanswered() ? null : 'Already allowed; the command is running' })
    // Withdrawn and not by the vault: the session was archived or deleted, and nobody is left to use what was asked for.
    .then(answer => typeof answer === 'object' || answer === 'withdrawn' && !controller.signal.aborted ? reject() : undefined)
    // Already decided elsewhere (the card, its clock): the vault keeps that outcome. Only the error code is logged.
    .catch((error: unknown) => createLogger('password-vault').warn({ code: error instanceof Error ? error.message : 'unknown' }, 'password ask reject not applied'))
    .finally(() => { if (open.get(view.requestId) === controller) open.delete(view.requestId) })
}

/** The request has its outcome (or ended): its Ask leaves every surface. */
export function endPasswordRequest(requestId: string): void {
  open.get(requestId)?.abort()
}
