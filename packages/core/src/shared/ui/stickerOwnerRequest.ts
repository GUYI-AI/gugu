/** Only host-read messages qualify. Image metadata and tool arguments are never owner approval. */
export type StickerRequestMessage = {
  id: string; chat_id: string; sender_user_id: string; content: string; seq: number
  content_type?: string; created_at?: string; file_item_id?: string | null; is_sticker?: boolean
  is_whisper?: boolean; retracted_at?: string | null; deleted_at?: string | null; deleted_for_me?: boolean; unreadable?: boolean
}
/** This comes from the current native input only, never from the agent's tool arguments. */
export type StickerPanelRequest = { id: string; at: number }

const visible = (message: StickerRequestMessage) => message.id && message.chat_id &&
  Number.isSafeInteger(message.seq) && message.seq > 0 && message.is_whisper === false &&
  !message.retracted_at && !message.deleted_at && !message.deleted_for_me && !message.unreadable

function assertSource(source: StickerRequestMessage) {
  if (!visible(source)) throw new Error('A visible source image is required')
}

export function assertStickerOwnerRequest(request: StickerRequestMessage | null, owner: string, source?: StickerRequestMessage) {
  // Inspect provenance, not intent. A caption or image text is not an owner-authored text message.
  if (!request || !owner || !visible(request) || request.sender_user_id !== owner ||
      request.content_type !== 'text' || request.file_item_id || typeof request.content !== 'string' || !request.content.trim()) {
    throw new Error('A visible owner-authored text request is required')
  }
  if (!source) return
  assertSource(source)
  // seq is the immutable per-chat send order; created_at also prevents a later wall-clock send.
  const sentAt = Date.parse(source.created_at ?? ''), askedAt = Date.parse(request.created_at ?? '')
  if (source.chat_id !== request.chat_id || source.seq > request.seq || !Number.isFinite(sentAt) ||
      !Number.isFinite(askedAt) || sentAt > askedAt) {
    throw new Error('The image must be in the same chat and no later than the owner request')
  }
}

export function assertStickerPanelRequest(request: StickerPanelRequest | null | undefined, source?: StickerRequestMessage): asserts request is StickerPanelRequest {
  if (!request || !request.id || !Number.isFinite(request.at) || request.at <= 0) {
    throw new Error('No current owner-panel input could be verified; cite a visible owner chat request')
  }
  if (!source) return
  assertSource(source)
  const sentAt = Date.parse(source.created_at ?? '')
  if (!Number.isFinite(sentAt) || sentAt > request.at) throw new Error('The image must have been sent before or at the owner input')
}
