import { PASSWORD_ASK_REJECT, PASSWORD_ASK_SOURCE, passwordRunVisible, type PasswordRequestView } from '@gugu/core/shared/passwordBetaProtocol'
import { createLogger } from '../lib/logger'
import { loadAsks } from '../sessionpage/host-api/asks'
import { loadOpenPasswordRequests, loadSessionTimelineService } from '../sessionpage/host-api/password-vault-asks'

/** Password fill/save/run show a session Ask across composer, chat, phone and attention surfaces outside the turn.
 * The vault settles the request and the Ask closes after delivery. A surface without the card offers its one option,
 * 「拒绝」: `reject` turns down this request only (the agent goes on, and reads the outcome as from the card).
 * `gone`: the session was archived or deleted while the Ask was open, which is until the outcome is delivered. */
const open = new Map<string, AbortController>()

export async function openPasswordRequest(view: PasswordRequestView, reject: () => Promise<void> | void, unanswered = () => true, gone = reject): Promise<void> {
  const [{ ask }, { readSessionRow }, { rememberPasswordRequest }] = await Promise.all([loadAsks(), loadSessionTimelineService(), loadOpenPasswordRequests()])
  if (!readSessionRow(view.sessionId)) throw new Error('password_notification_unavailable')
  rememberPasswordRequest(view)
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
    .then(answer => {
      if (typeof answer === 'object') return reject()
      // Withdrawn and not by the vault: the session was archived or deleted, and nobody is left to use what was asked for.
      if (answer !== 'withdrawn' || controller.signal.aborted) return
      createLogger('password-vault').info({ sessionId: view.sessionId, kind: view.kind }, 'password request ended with its session')
      return gone()
    })
    // Already decided elsewhere (the card, its clock): the vault keeps that outcome. Only the error code is logged.
    .catch((error: unknown) => createLogger('password-vault').warn({ code: error instanceof Error ? error.message : 'unknown' }, 'password ask reject not applied'))
    .finally(() => { if (open.get(view.requestId) === controller) open.delete(view.requestId) })
}

/** A request that ended because the vault closed or the window went (another account was chosen, Gugu is quitting) is told
 * after this: a process that is stopping would only start its Agent's turn and break it off. By then it is gone and its next
 * start tells (open-password-requests.ts); one that stays tells it now. */
const STOPPED_BY_MS = 30_000
export const unlessStopping = () => new Promise<void>(resolve => { setTimeout(resolve, STOPPED_BY_MS).unref?.() })
/** Allowed, and nobody is left who knows how it ended: the window or the process that ran it is gone. */
export const RUN_RESULT_LOST = '咕咕切换了账号、重启过，或者和它的窗口断开了，没有等到命令的结果。它可能已经跑了一部分：先查清楚，再决定要不要重新请求。'
/** The command may start from here on: should this process stop, its Agent is told that part of it may have run. Every
 * surface showing its Ask says it is running, also one without the vault. */
export async function passwordRunStarting(sessionId: string, requestId: string): Promise<void> {
  const [{ passwordRunStarting: remember }, { amend }] = await Promise.all([loadOpenPasswordRequests(), loadAsks()])
  remember(requestId)
  amend(sessionId, requestId, { running: true })
}

/** The request has its outcome (or ended): its Ask leaves every surface. */
export function endPasswordRequest(requestId: string): void {
  open.get(requestId)?.abort()
}
