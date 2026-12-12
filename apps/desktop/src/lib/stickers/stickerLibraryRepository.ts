import { anySignal } from '@gugu/core/shared/anySignal'
import { currentAuthSessionSignal } from '../authSessionLoss'
import { imageSize } from '../files/imagePreview'
import { getRendererAccessToken, getRendererSession, observeRendererSession } from '../sessionPublication'
import { identityDb } from '../supabase'
import { safeStickerName, type PreparedSticker } from './customStickerImage'
import {
  STICKER_RPC_BATCH, StickerLibraryError, stickerLibraryFault, type StickerLibraryCursor, type StickerLibraryFilter,
  type StickerLibraryItem, type StickerDescription, type StickerMeta, type StickerMutationResult,
} from './stickerLibraryModels'
import { parseStickerUndoCopy, parseStickerFile, parseStickerOverview, parseStickerPage, parseStickerReceipts, parseStickerUpload, stickerBase64 } from './stickerLibraryWire'
import { stickerWriteDb } from './stickerWriteTransport'

let account = getRendererSession()?.user.id
let generation = new AbortController()
observeRendererSession(({ session }) => {
  const next = session?.user.id
  if (next === account) return
  generation.abort(new StickerLibraryError('revoked'))
  generation = new AbortController()
  account = next
})

export function stickerOwnerSignal(ownerId: string, local?: AbortSignal) {
  if (!ownerId || ownerId !== account || getRendererSession()?.user.id !== ownerId) throw new StickerLibraryError('revoked')
  return local ? anySignal([generation.signal, local]) : generation.signal
}

type WireQuery = { abortSignal: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: { code: string } | null; status?: number }> }
type WriteQuery = WireQuery & { retry: (enabled: boolean) => WriteQuery; setHeader: (name: string, value: string) => WriteQuery }
async function rpc(query: WireQuery, signal: AbortSignal, write = false): Promise<unknown> {
  signal.throwIfAborted()
  const failure = () => new StickerLibraryError(write ? 'uncertain' : 'offline')
  const response = await Promise.resolve(query.abortSignal(signal)).catch(() => { signal.throwIfAborted(); throw failure() })
  signal.throwIfAborted()
  if (response.error) {
    // A rejected-token response may renew credentials for future reads, but is not an acknowledgement of this write.
    if (write && (response.status === 401 || response.error.code === 'PGRST301')) throw failure()
    if (['42501', 'PGRST301'].includes(response.error.code)) throw new StickerLibraryError('revoked')
    if (response.error.code === 'PGRST202') throw new StickerLibraryError('requiresMigration')
    throw failure()
  }
  return response.data
}

async function writeRpc(query: WriteQuery, owner: string, local?: AbortSignal): Promise<unknown> {
  const signal = anySignal([stickerOwnerSignal(owner, local), currentAuthSessionSignal()])
  signal.throwIfAborted()
  const accessToken = getRendererAccessToken()
  if (!accessToken) throw new StickerLibraryError('revoked')
  // Hold the exact bearer with the already-bound account generation; never allow an SDK fallback to anon or another login.
  return rpc(query.retry(false).setHeader('Authorization', `Bearer ${accessToken}`), signal, true)
}

export async function stickerOverview(owner: string, signal?: AbortSignal) {
  return parseStickerOverview(await rpc(identityDb.rpc('sticker_library_overview', {}), stickerOwnerSignal(owner, signal)))
}

export async function listStickerPage(owner: string, filter: StickerLibraryFilter, cursor: StickerLibraryCursor | null, signal?: AbortSignal) {
  return parseStickerPage(await rpc(identityDb.rpc('list_my_sticker_page', {
    p_view: filter.view, p_collection: filter.collectionId, p_query: filter.query, p_before_at: cursor?.beforeAt ?? null, p_before_id: cursor?.beforeId ?? null,
  }), stickerOwnerSignal(owner, signal)))
}

export async function stageStickerFile(owner: string, id: string, local?: AbortSignal) {
  const signal = stickerOwnerSignal(owner, local)
  const { name, picture, addedAt } = parseStickerFile(await rpc(identityDb.rpc('read_my_sticker', { p_id: id }), signal), id)
  const size = await imageSize(picture)
  signal.throwIfAborted()
  if (!size || size.width > 512 || size.height > 512) throw new StickerLibraryError('invalidResponse')
  return new File([picture], safeStickerName(name) + (picture.type === 'image/png' ? '.png' : '.webp'),
    { type: picture.type, lastModified: Date.parse(addedAt) })
}

export async function readStickerUndoCopy(owner: string, id: string, local?: AbortSignal) {
  return parseStickerUndoCopy(await rpc(identityDb.rpc('read_my_sticker', { p_id: id }), stickerOwnerSignal(owner, local)), id)
}

export async function markStickerPicked(owner: string, id: string, signal?: AbortSignal) {
  await writeRpc(stickerWriteDb.rpc('mark_my_sticker_picked', { p_id: id }), owner, signal)
}

export type StickerUpload = Pick<StickerMeta, 'name' | 'tags' | 'collectionId'> & PreparedSticker & { id: string; metadata?: StickerDescription }
async function uploadItem(item: StickerUpload) {
  const [picture, thumbnail] = await Promise.all([stickerBase64(item.picture), stickerBase64(item.thumbnail)])
  return { id: item.id, name: item.name, tags: item.tags, collection_id: item.collectionId,
    picture_b64: picture, picture_type: item.picture.type, thumbnail_b64: thumbnail, thumbnail_type: item.thumbnail.type, ...item.metadata }
}

export async function uploadStickerBatch(owner: string, items: StickerUpload[], local?: AbortSignal) {
  if (!items.length || items.length > STICKER_RPC_BATCH) throw new StickerLibraryError('invalidResponse')
  const signal = stickerOwnerSignal(owner, local)
  const uploads = await Promise.all(items.map(uploadItem))
  return parseStickerUpload(await writeRpc(stickerWriteDb.rpc('import_my_sticker_batch', { p_items: uploads }), owner, signal), items.map(x => x.id))
}

export async function reconcileStickerImport(owner: string, ids: string[], local?: AbortSignal) {
  return parseStickerReceipts(await rpc(identityDb.rpc('check_my_sticker_imports', { p_ids: ids }), stickerOwnerSignal(owner, local)), ids)
}

export async function writeOneSticker(owner: string, sticker: StickerUpload, signal: AbortSignal) {
  const [receipt] = await uploadStickerBatch(owner, [sticker], signal).catch(async error => {
    if (stickerLibraryFault(error) !== 'uncertain') throw error
    const receipts = await reconcileStickerImport(owner, [sticker.id], signal)
    if (!receipts.length) throw error
    return receipts
  })
  if (!receipt) throw new StickerLibraryError('uncertain')
  return receipt
}

async function mutate(query: WriteQuery, owner: string, local?: AbortSignal): Promise<StickerMutationResult> {
  const result = await writeRpc(query, owner, local)
  switch (result) {
    case 'ok': case 'conflict': case 'invalid': case 'missing': case 'full': case 'nameTaken': return result
    default: throw new StickerLibraryError('uncertain')
  }
}

export function updateSticker(owner: string, base: Pick<StickerLibraryItem, 'id' | 'revision'>, fields: StickerMeta, signal?: AbortSignal) {
  return mutate(stickerWriteDb.rpc('update_my_sticker', { p_id: base.id, p_revision: base.revision,
    p_name: fields.name, p_tags: fields.tags, p_collection: fields.collectionId, p_favorite: fields.favorite }), owner, signal)
}
export function removeSticker(owner: string, base: Pick<StickerLibraryItem, 'id' | 'revision'>, signal?: AbortSignal) {
  return mutate(stickerWriteDb.rpc('remove_my_sticker', { p_id: base.id, p_revision: base.revision }), owner, signal)
}
export function writeStickerCollection(owner: string, change: { id: string; revision: number | null; name: string | null; delete: boolean }, signal?: AbortSignal) {
  return mutate(stickerWriteDb.rpc('write_my_sticker_collection', { p_id: change.id, p_revision: change.revision, p_name: change.name, p_delete: change.delete }), owner, signal)
}

/** Only fill the four description fields on the revision this import created. */
export async function patchStickerDescription(owner: string, base: Pick<StickerLibraryItem, 'id' | 'revision'>, metadata: StickerDescription, signal: AbortSignal) {
  const result = await writeRpc(stickerWriteDb.rpc('patch_my_sticker', {
    p_id: base.id, p_revision: base.revision, p_patch: metadata,
  }), owner, signal) as { id?: unknown; status?: unknown; revision?: unknown } | null
  if (result?.id !== base.id) throw new StickerLibraryError('invalidResponse')
  if (result.status === 'ok' && result.revision === base.revision + 1) return { status: 'ok' as const, revision: result.revision as number }
  if (['conflict', 'missing', 'invalid'].includes(String(result.status))) return { status: 'unchanged' as const }
  throw new StickerLibraryError('invalidResponse')
}
