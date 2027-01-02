// @@@session-input-outbox — the person's input to a session, as the outbox kind `sessionInput`.
//   · lane = the session on its host: one session's inputs go in order; a host that hangs holds up only its own sessions;
//   · it goes to its host at once, also while the agent works: the host holds the waiting ones (the queue above the composer);
//   · the id is the input's clientMessageId: the host takes it once ([conversationId, clientMessageId] and session_pending);
//   · a host that refuses an input (its admission) fails it for the person to retry, edit or discard; one that does not
//     answer is tried again, shown undelivered after three retries, and sent again when hosts or the network come back;
//   · its files are this device's until it goes, as a chat's are (`holdTurnFile`, sentFileCopies): its copy draws them
//     from here at once, and its send puts them in the agent's folder first; bytes gone with a restart are chosen again
//     (needs-file), never sent as a dead link.
// The rest of the renderer reads these writes as SessionInput rows (state().rows), the shape the composer and the
// transcript draw.

import { useMemo, useSyncExternalStore } from 'react'
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import { sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
import { isServerRefusal } from '@gugu/core/shared/serverRefusal'
import { upgradeStoredTurnFiles, type LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import { i18n } from '@/i18n'
import { chatSendFailureReason } from '@/components/chat/chatSendFailureNotice'
import { filePictureKey } from '@/components/markdown/pictureBox'
import { acquireFilePreview, imageSize } from '../../files/imagePreview'
import { rememberPictureSize } from '../../files/pictureSizes'
import { holdSentFile, releaseSentFile, sentFileOf, sentFilePreview } from '../../files/sentFileCopies'
import { SessionInputFailureError, type SessionInput, type SessionInputFailure } from '../../sessionInput'
import { outbox, OutboxRejected, OutboxTimeout, type OutboxFailure, type OutboxItem, type OutboxKind } from '..'

export const SESSION_INPUT = 'sessionInput'
const HOST_ANSWER_MS = 30_000

/** What is stored; the outbox keeps the id, the account, the order and the outcome. */
export type SessionSend = Omit<SessionInput, 'id' | 'accountId' | 'failure' | 'admission' | 'undelivered' | 'retrying'>

const CODES = new Set(['host-offline', 'host-not-ready', 'phone-unconfirmed', 'no-acknowledgement'])
function failureOf(failure: OutboxFailure): SessionInputFailure {
  return failure.code && CODES.has(failure.code) ? { code: failure.code } as SessionInputFailure
    : { code: 'send-failed', message: failure.message, ...(failure.reason === 'needs-file' ? { needsFile: true as const } : {}) }
}

// ── its files ─────────────────────────────────────────────────────────────────────────────────────────────────────

type HeldFile = NonNullable<SessionInput['heldFiles']>[number]
/** Held files no write has taken yet (a composer's send builds its words first): the next enqueue that links one takes it. */
const unclaimed = new Map<string, HeldFile & { folderChatId?: string }>()

/**
 * Holds a file a turn sends (sentFileCopies, the chat's own) and answers the link its words carry: drawn from here from
 * the first frame, until its write is settled and a while after. A picture is measured before its link is answered, as a
 * chat's send is (gugu#4903): its first frame already has its final size. One that cannot be measured goes without one.
 * One already in the folder is held under its folder file's id; any other under a fresh one, and its send puts it in its
 * agent's folder first (`folderChatId`, here or given when its words are sent).
 */
export async function holdTurnFile(file: File, where: { inFolder: LinkedFolderFile } | { folderChatId?: string }): Promise<LinkedFolderFile> {
  const linked = 'inFolder' in where ? where.inFolder : { itemId: crypto.randomUUID(), name: file.name || 'file' }
  holdLocalCopy(linked.itemId, file, file.type.startsWith('image/') ? await imageSize(file) : undefined)
  unclaimed.set(linked.itemId, { id: linked.itemId, name: linked.name,
    ...('inFolder' in where ? { inFolder: true as const } : where.folderChatId ? { folderChatId: where.folderChatId } : {}) })
  return linked
}

function holdLocalCopy(id: string, file: Blob, size: { width: number; height: number } | undefined): void {
  const preview = acquireFilePreview(file)
  holdSentFile(id, file, preview.url, size, preview.release)
  if (size) rememberPictureSize(filePictureKey({ itemId: id }), size)
}

/** Put in the folder this run: a send tried again does not put the same file in twice. */
const placed = new Map<string, LinkedFolderFile>()

/**
 * Before each attempt, outside its deadline: every held file not in the folder goes in, and the words name the folder
 * file. Its copy here is held under the folder file's id too: the host's row and the transcript draw the same bytes.
 */
async function placeHeldFiles(item: OutboxItem<SessionSend>, signal: AbortSignal): Promise<OutboxItem<SessionSend>> {
  const { heldFiles, folderChatId, ...payload } = item.payload
  let text = payload.text
  for (const held of heldFiles ?? []) {
    if (held.inFolder) continue
    let file = placed.get(held.id)
    if (!file) {
      const bytes = sentFileOf(held.id)
      if (!bytes) throw new OutboxRejected(i18n.t('outbox.selectFileAgain', { ns: 'messaging' }), 'needs-file')
      if (!folderChatId) throw new OutboxRejected('Session input has files and no folder')
      const { placeFolderFile } = await import('../../files/attachmentsEndpoint')
      const put = await placeFolderFile(bytes instanceof File ? bytes : new File([bytes], held.name, { type: bytes.type }), { chatId: folderChatId, owner: item.accountId }, { signal })
      signal.throwIfAborted()
      holdLocalCopy(put.itemId, bytes, sentFilePreview({ kind: 'item', itemId: held.id }, held.id)?.size)
      placed.set(held.id, put)
      file = put
    }
    text = text.split(groupFileLink(held.id)).join(groupFileLink(file.itemId))
  }
  return { ...item, payload: { ...payload, text } }
}

function releaseHeldFiles(item: OutboxItem<SessionSend>): void {
  for (const { id } of item.payload.heldFiles ?? []) {
    releaseSentFile(id)
    const put = placed.get(id)
    if (put) releaseSentFile(put.itemId)
    placed.delete(id)
  }
}

const sendOf = (input: SessionInput): SessionSend => {
  const { id: _id, accountId: _account, failure: _failure, admission: _admission, undelivered: _undelivered, retrying: _retrying, ...send } = input
  return send
}

function inputOf(item: OutboxItem<SessionSend>): SessionInput {
  // A write stored by a build with a composer queue still names its place there: the host holds the waiting ones now.
  const { sendQueue: _old, releasedFromQueue: _released, ...send } = item.payload as SessionSend & { sendQueue?: unknown; releasedFromQueue?: unknown }
  return {
    ...send, id: item.id, accountId: item.accountId,
    ...(item.failure ? { failure: failureOf(item.failure) } : {}),
    ...(item.failure && item.state === 'sending' ? { retrying: true as const } : {}),
    ...(item.state === 'failed' && item.failure?.reason !== 'unreachable' ? { admission: 'rejected' as const } : {}),
    ...(item.state === 'failed' && item.failure?.reason === 'unreachable' ? { undelivered: true as const } : {}),
  }
}

export function sessionInputKind(deps: {
  /** Hands the input to its host; throws SessionInputFailureError / an admission error when it is not taken. */
  send(input: SessionInput): Promise<void>
  onState?(input: SessionInput, state: OutboxItem['state']): void
  onSettled?(input: SessionInput): void
}): OutboxKind<SessionSend> {
  const settled = (item: OutboxItem<SessionSend>) => {
    releaseHeldFiles(item)
    publishRows()
    deps.onSettled?.(inputOf(item))
  }
  return {
    name: SESSION_INPUT,
    lane: (send) => `session:${send.deviceId ?? 'local'}/${send.sessionId}`,
    timeoutMs: HOST_ANSWER_MS,
    prepare: placeHeldFiles,
    showRetry: true,
    async send(item) {
      // A host that took the input and failed afterwards (a notification) still took it.
      try { await deps.send(inputOf(item)) } catch (error) { if (sessionInputAdmission(error) !== 'accepted') throw error }
    },
    failure(error): OutboxFailure {
      if (error instanceof OutboxTimeout) return { reason: 'unreachable', message: 'no-acknowledgement', code: 'no-acknowledgement' }
      if (error instanceof SessionInputFailureError) return { reason: 'unreachable', message: error.failure.code, code: error.failure.code }
      if (error instanceof OutboxRejected) return { reason: error.reason, message: error.message, code: 'send-failed' }
      // The server refused a file the turn carries (over its size limit, a folder's rule): the same file is refused again.
      if (error instanceof AttachmentsError && isServerRefusal(error)) return { reason: 'rejected', message: chatSendFailureReason(error, i18n.getFixedT(null, 'messaging')), code: 'send-failed' }
      const message = error instanceof Error ? error.message : String(error)
      // Only the receiving boundary can refuse: anything else is sent again.
      return { reason: sessionInputAdmission(error) === 'rejected' ? 'rejected' : 'unreachable', message, code: 'send-failed' }
    },
    onState: (item) => {
      publishRows()
      deps.onState?.(inputOf(item), item.state)
    },
    onAck: settled,
    onDiscard: settled,
  }
}

// ── the rows the renderer reads (shared by every bundle in this window) ────────────────────────────────────────────

type State = { accountId: string | null; rows: readonly SessionInput[]; listeners: Set<() => void>; valid: () => boolean }
const KEY = '__GUGU_NATIVE_INPUT_OUTBOX__'
export const EMPTY: readonly SessionInput[] = []
const fallback: State = { accountId: null, rows: EMPTY, listeners: new Set(), valid: () => false }
export const state = (): State => {
  if (typeof window === 'undefined') return fallback
  const host = window as unknown as Record<string, unknown>
  return (host[KEY] ??= { accountId: null, rows: EMPTY, listeners: new Set(), valid: () => false }) as State
}
export const changed = () => { for (const listener of [...state().listeners]) listener() }
export const sessionInputOutboxAvailable = (): boolean => state().valid()

/** The account's session inputs as rows, in lane order. */
export function publishRows(): void {
  const own = state()
  const rows = own.valid() ? (outbox().items() as OutboxItem<SessionSend>[]).filter(item => item.kind === SESSION_INPUT && item.accountId === own.accountId).map(item => upgradeStoredTurnFiles(inputOf(item))) : EMPTY
  own.rows = rows.length ? rows : EMPTY
  changed()
}

function requireAvailable(): void {
  if (!state().valid()) throw new Error('Session input outbox is not available for this account')
}

/** Every change to the session inputs goes in this order. */
let writing: Promise<unknown> = Promise.resolve()
function write<T>(operation: () => Promise<T>): Promise<T> {
  const written = writing.catch(() => undefined).then(() => { requireAvailable(); return operation() })
  writing = written
  return written
}
const sessionRows = (sessionId: string) => state().rows.filter(row => row.sessionId === sessionId)

/** Checked before an input is taken (refused here, before it is queued, its words stay in the composer). */
let beforeEnqueue: (input: Pick<SessionInput, 'deviceId' | 'sessionId' | 'text' | 'attachments' | 'annotations' | 'steerIfBusy'> & { queued: boolean }) => void = () => {}
export function setSessionInputEnqueueCheck(check: typeof beforeEnqueue): () => void {
  beforeEnqueue = check
  return () => { if (beforeEnqueue === check) beforeEnqueue = () => {} }
}

/** Told when a person sends or resends an input to a host. The outbox's own resends never come here. */
let personSends: (deviceId: string | null) => void = () => {}
export function setSessionInputPersonSendListener(listener: typeof personSends): () => void {
  personSends = listener
  return () => { if (personSends === listener) personSends = () => {} }
}

/**
 * One session's inputs go in their lane's order; `queued` says only where its copy is drawn until its host holds it: the
 * queue above the composer (sent while the agent worked) or the transcript (`false`), every caller says which.
 * `id`: the message's id when it already has one (a new session's first message: `creationMessageId`). `folderChatId`:
 * where its held files go, when they were held before that was known.
 */
export function enqueueSessionInput(target: Pick<SessionInput, 'deviceId' | 'sessionId' | 'text' | 'attachments' | 'annotations' | 'steerIfBusy'>
  & { queued: boolean; id?: string; folderChatId?: string }, onAccepted?: () => void): Promise<SessionInput> {
  const { id, folderChatId: given, ...send } = target
  return write(async () => {
    beforeEnqueue(send)
    // The held files its words link are its own from here (`holdTurnFile`).
    const claimed = [...unclaimed.values()].filter(({ id: held }) => send.text.includes(groupFileLink(held)))
    const heldFiles = claimed.map(({ folderChatId: _folder, ...file }) => file)
    const folderChatId = claimed.find(file => file.folderChatId)?.folderChatId ?? (heldFiles.some(file => !file.inFolder) ? given : undefined)
    const item = await outbox().enqueue<SessionSend>(SESSION_INPUT, { ...send, ...(heldFiles.length ? { heldFiles } : {}), ...(folderChatId ? { folderChatId } : {}), createdAt: Date.now() },
      { id, beforePublish: onAccepted })
    for (const file of heldFiles) unclaimed.delete(file.id)
    publishRows()
    personSends(send.deviceId)
    return inputOf(item)
  })
}

/** The person asked to send the undelivered inputs again now (they also go again on their own when hosts come back). */
export async function retrySessionInputs(): Promise<void> {
  requireAvailable()
  outbox().kick(SESSION_INPUT)
}

/** The clicked input only: a refused or undelivered one goes again with a fresh budget. */
export function retrySessionInput(id: string): Promise<void> {
  return write(() => resend(id))
}

async function resend(id: string): Promise<void> {
  const input = state().rows.find(row => row.id === id)
  await outbox().retry(id)
  if (input) personSends(input.deviceId)
}

export function changeRejectedSessionInput(id: string, action: { kind: 'retry' } | { kind: 'edit'; text: string } | { kind: 'discard' }): Promise<void> {
  return write(async () => {
    const input = state().rows.find(row => row.id === id)
    if (!input || input.admission !== 'rejected') throw new Error('Session input is not awaiting a manual decision')
    if (action.kind === 'retry') return resend(id)
    if (action.kind === 'edit') {
      if (!action.text.trim()) throw new Error('Session input is empty')
      await outbox().edit(id, { ...sendOf(input), text: action.text })
      personSends(input.deviceId)
      return
    }
    await outbox().discard(id)
  })
}

export function useQueuedSessionInputs(sessionId: string): readonly SessionInput[] {
  const rows = useSyncExternalStore(subscribeSessionInputs, () => state().rows, () => EMPTY)
  return useMemo(() => rows.filter(row => row.sessionId === sessionId), [rows, sessionId])
}

/** Non-React transcript stores observe the same account-scoped sender rows as the phone. */
export function queuedSessionInputs(sessionId: string): readonly SessionInput[] {
  return state().valid() ? sessionRows(sessionId) : EMPTY
}

export function subscribeSessionInputs(listener: () => void): () => void {
  state().listeners.add(listener)
  return () => { state().listeners.delete(listener) }
}

export function useSessionInputAccount(): string | null {
  return useSyncExternalStore(subscribeSessionInputs, () => state().valid() ? state().accountId : null, () => null)
}
