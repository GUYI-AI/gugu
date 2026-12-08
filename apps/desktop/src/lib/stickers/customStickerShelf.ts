import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { imageSize } from '../files/imagePreview'
import { getRendererSession, observeRendererSession } from '../sessionPublication'
import { identityDb } from '../supabase'
import { MAX_STICKERS, MAX_STICKER_BYTES, MAX_THUMBNAIL_BYTES, prepareSticker, safeStickerName, StickerShelfError } from './customStickerImage'

export type ShelfSticker = { id: string; name: string; thumbnail: Blob; addedAt: number }
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const failure = () => new StickerShelfError('sync')

// A thumbnail cache, not a local second source of truth. No full images, auth tokens, public URLs or pending writes.
let account = getRendererSession()?.user.id, generation = new AbortController(), cached: ShelfSticker[] | undefined, pendingList: Promise<ShelfSticker[]> | undefined, listSequence = 0
observeRendererSession(({ session }) => {
  const next = session?.user.id
  if (next === account) return
  generation.abort(new StickerShelfError('account'))
  generation = new AbortController()
  account = next
  cached = undefined
  pendingList = undefined
  listSequence++
})
function forOwner(owner: string) {
  if (!owner || owner !== account || getRendererSession()?.user.id !== owner) throw new StickerShelfError('account')
  return generation.signal
}

export function cachedShelfStickers(owner: string) {
  return account && owner === account ? cached : undefined
}

type Rpc = 'list_my_stickers' | 'read_my_sticker' | 'save_my_sticker' | 'delete_my_sticker'
async function rpc(name: Rpc, args: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  const uncertain = () => new StickerShelfError(name === 'save_my_sticker' ? 'saveUnknown' : name === 'delete_my_sticker' ? 'deleteUnknown' : 'sync')
  const response = await Promise.resolve(identityDb.rpc(name, args).abortSignal(signal)).catch(() => {
    signal.throwIfAborted()
    throw uncertain()
  })
  signal.throwIfAborted()
  const { data, error } = response
  if (error) {
    if (error.code === '42501' || error.code === 'PGRST301') {
      // The same subject may have been suspended without a local sign-out. Do not keep its old thumbnails visible.
      cached = undefined; pendingList = undefined; listSequence++
      throw new StickerShelfError('account')
    }
    if (error.code === '23514' && error.message.includes('sticker_shelf_full')) throw new StickerShelfError('full')
    if (error.code === '22023') throw new StickerShelfError('format')
    if (error.code === 'PGRST202') throw failure() // service does not have the companion migration
    throw uncertain()
  }
  return data
}

// Chunk conversions so even the largest allowed picture does not exceed the JS argument-stack limit.
async function encode(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x4000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000))
  return btoa(binary)
}

function raster(raw: unknown, type: unknown, maxBytes: number, maxEdge: number) {
  if (typeof raw !== 'string' || (type !== 'image/webp' && type !== 'image/png')) throw failure()
  // PostgreSQL may insert a newline every 76 characters. Check input size before any allocation.
  const cap = 4 * Math.ceil(maxBytes / 3)
  if (raw.length > cap + 2 * Math.ceil(cap / 76)) throw failure()
  const b64 = raw.replace(/[\r\n]/g, '')
  if (!b64 || b64.length > cap) throw failure()
  let binary: string
  try { binary = atob(b64) } catch { throw failure() }
  if (binary.length > maxBytes) throw failure()
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
  const dims = imagePixelSize(bytes)
  if (!dims || dims.width > maxEdge || dims.height > maxEdge || (type === 'image/png' ? bytes[0] !== 0x89 : bytes[0] !== 0x52)) throw failure()
  return new Blob([bytes], { type })
}

function meta(value: unknown) {
  if (!value || typeof value !== 'object') throw failure()
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !uuid.test(row.id) || typeof row.name !== 'string' || !row.name || row.name.length > 256
    || typeof row.added_at !== 'string' || !Number.isFinite(Date.parse(row.added_at))) throw failure()
  return { row, id: row.id, name: safeStickerName(row.name), addedAt: Date.parse(row.added_at) }
}

export async function listShelfStickers(owner: string): Promise<ShelfSticker[]> {
  const signal = forOwner(owner)
  if (pendingList) return pendingList
  const read = fetchList(signal, ++listSequence)
  pendingList = read
  const settled = () => { if (pendingList === read) pendingList = undefined }
  void read.then(settled, settled)
  return read
}

async function fetchList(signal: AbortSignal, sequence: number): Promise<ShelfSticker[]> {
  const rows = await rpc('list_my_stickers', {}, signal)
  if (!Array.isArray(rows) || rows.length > MAX_STICKERS) throw failure()
  const items = rows.map(value => {
    const { row, id, name, addedAt } = meta(value)
    return { id, name, addedAt, thumbnail: raster(row.thumbnail_b64, row.thumbnail_type, MAX_THUMBNAIL_BYTES, 96) }
  })
  signal.throwIfAborted()
  if (sequence === listSequence) cached = items
  return items
}

export async function importShelfSticker(owner: string, file: File): Promise<void> {
  const signal = forOwner(owner)
  const { name, picture, thumbnail } = await prepareSticker(file)
  const [pic, thumb] = await Promise.all([encode(picture), encode(thumbnail)])
  // One user intent, one ID. A later deliberate re-add gets a new ID that a stale delete cannot remove.
  const id = crypto.randomUUID()
  // No client-provided owner. The companion RPC derives the owner and enforces quotas in its transaction.
  await rpc('save_my_sticker', { p_id: id, p_name: name, p_picture_b64: pic, p_picture_type: picture.type,
    p_thumbnail_b64: thumb, p_thumbnail_type: thumbnail.type }, signal)
  if (!signal.aborted) { cached = undefined; pendingList = undefined; listSequence++ }
}

export async function readShelfSticker(owner: string, id: string): Promise<File> {
  const signal = forOwner(owner)
  if (!uuid.test(id)) throw new StickerShelfError('missing')
  const value = await rpc('read_my_sticker', { p_id: id }, signal)
  if (!value) throw new StickerShelfError('missing')
  const { row, id: readId, name, addedAt } = meta(value)
  if (readId !== id) throw failure()
  const picture = raster(row.picture_b64, row.picture_type, MAX_STICKER_BYTES, 512)
  const size = await imageSize(picture)
  signal.throwIfAborted()
  if (!size || size.width > 512 || size.height > 512) throw failure()
  return new File([picture], name + (picture.type === 'image/webp' ? '.webp' : '.png'), { type: picture.type, lastModified: addedAt })
}

export async function removeShelfSticker(owner: string, id: string): Promise<void> {
  const signal = forOwner(owner)
  if (!uuid.test(id)) throw new StickerShelfError('missing')
  await rpc('delete_my_sticker', { p_id: id }, signal)
  if (!signal.aborted) { cached = undefined; pendingList = undefined; listSequence++ }
}
