import { anySignal } from '@gugu/core/shared/anySignal'
import { gatewayVoiceInvoke } from '../voice/voice-access'
import { patchStickerDescription } from './stickerLibraryRepository'
import { stickerDescriptionFrames } from './stickerDescriptionFrames'
import { parseStickerDescription, stickerDescriptionRequest } from './stickerDescriptionRequest'

export type DescribedSticker = {
  id: string; revision: number; picture: Blob; descriptionCancelled?: boolean; descriptionWrite?: Promise<void>
}
const queues = new WeakMap<AbortSignal, Promise<void>>()

/** Undo never waits for the model, but cannot race a metadata write already sent to the library. */
export async function cancelStickerDescription(item: DescribedSticker) {
  item.descriptionCancelled = true
  await item.descriptionWrite
}

/** A separate background queue: decoding/saving the next batch never waits for a model. */
export function describeStickerBatch(owner: string, items: DescribedSticker[], signal: AbortSignal, refreshed: () => void) {
  const previous = queues.get(signal) ?? Promise.resolve()
  const pending = previous.then(() => describe(owner, items, signal, refreshed)).catch(() => {})
  queues.set(signal, pending)
  void pending.then(() => { if (queues.get(signal) === pending) queues.delete(signal) })
  return pending
}

function readTicket(raw: Record<string, unknown>, sessionId: string) {
  const keys = ['session_id', 'token', 'model_id', 'relay_url', 'expires_at']
  if (keys.some(key => typeof raw[key] !== 'string' || !raw[key])) return null
  const ticket = raw as { session_id: string; token: string; model_id: string; relay_url: string; expires_at: string }
  const expires = Date.parse(ticket.expires_at)
  if (raw.spend_blocked || ticket.session_id !== sessionId || !Number.isFinite(expires) || expires <= Date.now()) return null
  const relay = new URL(ticket.relay_url)
  if (relay.protocol !== 'https:' || relay.username || relay.password || relay.search || relay.hash) return null
  return { model: ticket.model_id, token: ticket.token, url: relay.href.replace(/\/$/, '') + '/v1/chat/completions', expires }
}

async function annotate(owner: string, item: DescribedSticker, ticket: NonNullable<ReturnType<typeof readTicket>>, signal: AbortSignal, refreshed: () => void) {
  let images: string[]
  try { images = await stickerDescriptionFrames(item.picture, signal) } catch { return }
  signal.throwIfAborted()
  if (item.descriptionCancelled) return
  // Login JWTs only reach model-access; this short-lived one-model token only reaches the gateway.
  // The images go through the gateway to the model provider, never a server-side description queue.
  const response = await fetch(ticket.url, { method: 'POST', cache: 'no-store', signal: anySignal([signal, AbortSignal.timeout(15000)]),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ticket.token}` },
    body: JSON.stringify(stickerDescriptionRequest(ticket.model, images)) }).catch(() => null)
  signal.throwIfAborted()
  if (!response?.ok) {
    // These responses reject the batch's shared auth or balance, not the individual image.
    if (response && [401, 402, 403].includes(response.status)) throw new Error('Image description ticket rejected')
    return
  }
  const payload: unknown = await response.json().catch(() => null)
  const content = (payload as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content
  const metadata = parseStickerDescription(content)
  signal.throwIfAborted()
  if (!metadata || item.descriptionCancelled) return
  // This revision belongs to our insertion. A person's edit wins; never patch their new revision or their name.
  item.descriptionWrite = patchStickerDescription(owner, item, metadata, signal).then(result => {
    if (result.status === 'ok') { item.revision = result.revision; if (!signal.aborted) refreshed() }
  }).catch(() => {})
  await item.descriptionWrite
}

async function describe(owner: string, items: DescribedSticker[], generation: AbortSignal, refreshed: () => void) {
  if (generation.aborted || !items.some(item => !item.descriptionCancelled)) return
  const sessionId = crypto.randomUUID()
  const request = (action: string) => gatewayVoiceInvoke({ action, purpose: 'image_description', session_id: sessionId }, owner)
  // One bounded batch, without renew/retry loops; leave enough time before the ticket's 600-second expiry.
  const signal = anySignal([generation, AbortSignal.timeout(8 * 60_000)])
  try {
    const ticket = readTicket(await request('issue'), sessionId)
    if (!ticket) return
    const valid = anySignal([signal, AbortSignal.timeout(Math.max(0, ticket.expires - Date.now()))])
    for (const item of items) {
      valid.throwIfAborted()
      if (!item.descriptionCancelled) await annotate(owner, item, ticket, valid, refreshed)
    }
  } finally {
    // A lost/late issue response may still have created a ticket. Revoke that same batch UUID once.
    await request('revoke').catch(() => {})
  }
}
