import { MAX_FILE_BYTES } from './stickerLimits'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { attachmentFileRef, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'

export const STICKER_PAGE_SIZE = 24
export const MAX_LIBRARY_FILES_PER_PICK = 60
export const STICKER_RPC_BATCH = 6
export const STICKER_MAX_COLLECTIONS = 24
export const STICKER_MAX_TAGS = 8
export const STICKER_MAX_TAG_LENGTH = 24
export const STICKER_MAX_QUERY = 80

export type StickerLibraryView = 'all' | 'favorite' | 'recent'
export type StickerLibraryFilter = { view: StickerLibraryView; collectionId: string | null; query: string }
export type StickerLibraryCursor = { beforeAt: string; beforeId: string }
export type StickerMeta = { name: string; tags: string[]; collectionId: string | null; favorite: boolean }
export type StickerLibraryItem = StickerMeta & {
  id: string; thumbnail: Blob; revision: number; addedAt: string; lastPickedAt: string | null
}
export type StickerPage = { items: StickerLibraryItem[]; next: StickerLibraryCursor | null }
export type StickerCollection = { id: string; name: string; revision: number; count: number }
export type StickerOverview = {
  count: number; maxCount: number; bytes: number; maxBytes: number; duplicates: number; favorites: number; recent: number
  collections: StickerCollection[]
}
export type StickerMutationResult = 'ok' | 'conflict' | 'invalid' | 'missing' | 'full' | 'nameTaken'
export type StickerRestoreResult = { status: 'restored' | 'missing' | 'conflict' | 'full' | 'duplicate' | 'expired'; id: string }
export type StickerUploadResult = { id: string; status: 'imported' | 'duplicate' | 'full' | 'invalid'; existingId?: string }

export type StickerLibraryFault = 'revoked' | 'offline' | 'requiresMigration' | 'invalidResponse' | 'uncertain' | 'gone' | 'sourceChanged'
export class StickerLibraryError extends Error {
  constructor(readonly code: StickerLibraryFault) { super(code) }
}
export function stickerLibraryFault(error: unknown): StickerLibraryFault {
  return error instanceof StickerLibraryError ? error.code : 'offline'
}

export function trimmedStickerLabel(value: string, limit = 64): string {
  return Array.from(value.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim())
    .slice(0, limit).join('')
}

export function splitStickerTags(text: string) {
  const tags = text.split(/[，,]/u).map(tag => trimmedStickerLabel(tag, STICKER_MAX_TAG_LENGTH)).filter(Boolean)
  return [...new Set(tags.map(tag => tag.toLowerCase()))].slice(0, STICKER_MAX_TAGS)
}

export function stickerSourceIsEligible(meta: ParsedAttachment | null | undefined) {
  return !!meta && meta.source.kind === 'item' && meta.sizeBytes >= 0 && meta.sizeBytes <= MAX_FILE_BYTES && !!attachmentFileRef(meta.source) &&
    (/^image\/(?:png|jpeg|webp|gif)$/i.test(meta.mimeType) || /\.(png|jpe?g|webp|gif)$/i.test(meta.fileName))
}

export type ChatStickerAnchor = { chatId: string; messageId: string }

/** This only enables the shortcut; fresh source checks are still mandatory. */
export function mayCopyChatSticker(
  message: Pick<MessageItem, 'seq' | 'retracted_at' | 'is_whisper' | 'thread_root_id' | 'unreadable'>,
  streaming: boolean,
) {
  return !streaming && message.seq > 0 && !message.retracted_at &&
    !message.unreadable && !message.is_whisper && !message.thread_root_id
}
