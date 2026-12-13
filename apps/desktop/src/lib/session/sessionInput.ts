import { lifeHoldIsFailure, type LifeView } from '@/session/shared/core/sessions/session-life'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { SessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
export type SessionInput = {
  id: string; accountId: string; deviceId: string | null; sessionId: string; text: string; createdAt: number
  attachments?: import('@gugu/session-core/session-record/contract').SessionpageSessionSendRequest['attachments']
  annotations?: import('@gugu/session-core/session-record/contract').SessionpageSessionSendRequest['annotations']
  failure?: SessionInputFailure
  /** Only the receiving boundary can stop automatic recovery: a refused input waits for the person. */
  admission?: Exclude<SessionInputAdmission, 'accepted'>
  /** Not answered after its attempts: shown not sent with its resend, and sent again on its own when its host or the network comes back. */
  undelivered?: true
  retrying?: true
  /** Sent while the agent worked: until its host holds it, its copy is drawn in the queue above the composer. */
  queued?: boolean
  /** Sent to go now while the agent works: into its running turn where it takes one, else that turn stops first (the host decides). */
  steerIfBusy?: true
  baseline?: string[]
  afterTurnId?: string
  /**
   * The files its words link that this device holds (`holdTurnFile`): drawn from here; one not in the agent's folder yet
   * the send puts into `folderChatId`'s folder, and the words go with the folder file's link in place of the held one's.
   */
  heldFiles?: { id: string; name: string; inFolder?: true }[]
  folderChatId?: string
}
/** Failures the sender itself names; any other send error keeps the host's own words. */
export type SessionInputFailure =
  | { code: 'host-offline' }
  | { code: 'host-not-ready' }
  | { code: 'phone-unconfirmed' }
  | { code: 'no-acknowledgement' }
  /** `needsFile`: its bytes are gone (a restart): sent again it fails again; its files must be chosen again. */
  | { code: 'send-failed'; message: string; needsFile?: true }
export class SessionInputFailureError extends Error {
  constructor(readonly failure: Exclude<SessionInputFailure, { code: 'send-failed' }>) { super(failure.code) }
}
/** A host session_pending row as its LifeView shows it. */
export type HostPendingRow = LifeView['pending']['items'][number]
/**
 * The host's first row still to go (an accepted row is the agent's already): going when nothing holds it; body is what
 * it says (a delivery's own words, never its envelope).
 */
export function hostHeadRow(view: LifeView): (HostPendingRow & { going: boolean; body: string }) | undefined {
  const row = [...view.pending.items].filter(item => item.state !== 'accepted').sort((a, b) => a.seq - b.seq)[0]
  if (!row) return undefined
  const waiting = row.state === 'queued' || row.state === 'dispatching'
  return { ...row, going: waiting && view.hold !== 'user-stop' && !lifeHoldIsFailure(view.hold),
    body: readDeliveryEnvelope(row.text)?.body ?? row.text }
}
/** How long a send-now or a phone task send waits for its host to answer; the outbox keeps its own deadline. */
export async function withSessionInputDeadline<T>(operation: Promise<T>, timeoutMs = 30_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SessionInputFailureError({ code: 'no-acknowledgement' })), timeoutMs)
    })])
  } finally { if (timer) clearTimeout(timer) }
}
