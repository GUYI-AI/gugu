import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { MAX_STICKER_BYTES, MAX_THUMBNAIL_BYTES, THUMB_EDGE } from './stickerLimits'
import {
  STICKER_MAX_COLLECTIONS, STICKER_MAX_TAGS, STICKER_PAGE_SIZE, StickerLibraryError,
  type StickerCollection, type StickerLibraryItem, type StickerOverview, type StickerPage, type StickerUploadResult,
} from './stickerLibraryModels'

const invalid = () => new StickerLibraryError('invalidResponse')
const uuidShape = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const validId = (value: unknown): value is string => typeof value === 'string' && uuidShape.test(value)
const validDate = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))

function row(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}
function id(value: unknown) {
  if (!validId(value)) throw invalid()
  return value
}
function date(value: unknown) {
  if (!validDate(value)) throw invalid()
  return value
}
function text(value: unknown, length: number) {
  if (typeof value !== 'string' || !value || value.length > length * 2) throw invalid()
  return value
}
function count(value: unknown, min = 0) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw invalid()
  return value
}
function within(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw invalid()
  return value
}
function bool(value: unknown) {
  if (typeof value !== 'boolean') throw invalid()
  return value
}

export async function stickerBase64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x4000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000))
  return btoa(binary)
}

function raster(raw: unknown, type: unknown, maxBytes: number, maxEdge: number) {
  if (typeof raw !== 'string' || (type !== 'image/webp' && type !== 'image/png')) throw invalid()
  if (raw.length > 4 * Math.ceil(maxBytes / 3)) throw invalid()
  let binary: string
  try { binary = atob(raw) } catch { throw invalid() }
  if (binary.length > maxBytes) throw invalid()
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
  const dims = imagePixelSize(bytes)
  const signature = type === 'image/png' ? 0x89 : 0x52
  if (!dims || dims.width > maxEdge || dims.height > maxEdge || bytes[0] !== signature) throw invalid()
  return new Blob([bytes], { type })
}

function item(value: unknown): StickerLibraryItem {
  const it = row(value)
  return {
    id: id(it.id), name: text(it.name, 64), addedAt: date(it.added_at), revision: count(it.revision, 1),
    collectionId: it.collection_id === null ? null : id(it.collection_id),
    favorite: bool(it.favorite), tags: within(it.tags, STICKER_MAX_TAGS).map(tag => text(tag, 24)),
    lastPickedAt: it.last_picked_at === null ? null : date(it.last_picked_at),
    thumbnail: raster(it.thumbnail_b64, it.thumbnail_type, MAX_THUMBNAIL_BYTES, THUMB_EDGE),
  }
}

export function parseStickerPage(value: unknown): StickerPage {
  const wire = row(value)
  const next = wire.next === null ? null : row(wire.next)
  return { items: within(wire.items, STICKER_PAGE_SIZE).map(item), next: next ? { beforeAt: date(next.before_at), beforeId: id(next.before_id) } : null }
}

function collection(raw: unknown): StickerCollection {
  const wire = row(raw)
  return { id: id(wire.id), name: text(wire.name, 40), revision: count(wire.revision, 1), count: count(wire.count) }
}

export function parseStickerOverview(value: unknown): StickerOverview {
  const wire = row(value)
  return { count: count(wire.count), maxCount: count(wire.max_count, 1), bytes: count(wire.bytes), maxBytes: count(wire.max_bytes, 1),
    duplicates: count(wire.duplicates), favorites: count(wire.favorites), recent: count(wire.recent),
    collections: within(wire.collections, STICKER_MAX_COLLECTIONS).map(collection),
  }
}

export function parseStickerFile(value: unknown, expectedId: string) {
  if (value === null) throw new StickerLibraryError('gone')
  const wire = row(value)
  if (id(wire.id) !== expectedId) throw invalid()
  return { name: text(wire.name, 64), addedAt: date(wire.added_at), picture: raster(wire.picture_b64, wire.picture_type, MAX_STICKER_BYTES, 512) }
}

export function parseStickerUndoCopy(value: unknown, expectedId: string) {
  const { picture } = parseStickerFile(value, expectedId)
  const wire = row(value)
  // A stock dev backend without the metadata migration has none of these four fields.
  // A partially supplied or malformed schema must not silently lose metadata before delete.
  if (['description', 'search_terms', 'usage_scenarios', 'image_text'].every(key => !Object.hasOwn(wire, key))) return { picture }
  const field = (raw: unknown, max: number) => {
    if (typeof raw !== 'string' || [...raw].length > max) throw invalid()
    return raw
  }
  return { picture, metadata: {
    description: field(wire.description, 512), search_terms: within(wire.search_terms, 16).map(term => field(term, 40)),
    usage_scenarios: within(wire.usage_scenarios, 8).map(term => field(term, 80)), image_text: field(wire.image_text, 1024),
  } }
}

function uploadReceipt(raw: unknown, ids: string[]): StickerUploadResult {
  const r = row(raw)
  const key = id(r.id)
  if (!ids.includes(key)) throw invalid()
  if (r.status !== 'imported' && r.status !== 'duplicate' && r.status !== 'full' && r.status !== 'invalid') throw invalid()
  return { id: key, status: r.status, ...(r.status === 'duplicate' ? { existingId: id(r.existing_id) } : {}) }
}

export function parseStickerUpload(value: unknown, ids: string[]): StickerUploadResult[] {
  const fields = within(value, ids.length)
  if (fields.length !== ids.length) throw invalid()
  return fields.map((raw, index) => uploadReceipt(raw, [ids[index]!]))
}

export function parseStickerReceipts(value: unknown, ids: string[]): StickerUploadResult[] {
  const results = within(value, ids.length).map(raw => uploadReceipt(raw, ids))
  if (new Set(results.map(result => result.id)).size !== results.length) throw invalid()
  return results
}
