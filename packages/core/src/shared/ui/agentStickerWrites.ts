import { imagePixelSize } from '../imagePixelSize'
import { sourceFrames } from './stickerAnimation'
import { assertStickerOwnerRequest, type StickerRequestMessage, type StickerWriteAction } from './stickerOwnerRequest'
import type { StickerRpc } from './agentStickerLibrary'
const object = (raw: unknown): Record<string, unknown> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid sticker arguments or receipt')
  return raw as Record<string, unknown>
}
const id = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) throw new Error('A personal sticker UUID is required')
  return value
}
const boundedText = (value: unknown, max: number) => {
  if (typeof value !== 'string' || [...value].length > max || /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw new Error('Invalid sticker text')
  return value.trim()
}
export function stickerMetadata(raw: unknown) {
  const input = object(raw), out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (key === 'name' || key === 'description' || key === 'image_text') {
      out[key] = boundedText(value, key === 'name' ? 64 : key === 'description' ? 512 : 1024)
      if (key === 'name' && !out[key]) throw new Error('Sticker name is required')
    } else if (['tags', 'search_terms', 'usage_scenarios'].includes(key)) {
      const limit = key === 'search_terms' ? 16 : 8, length = key === 'tags' ? 24 : key === 'search_terms' ? 40 : 80
      if (!Array.isArray(value) || value.length > limit) throw new Error('Too many sticker terms')
      const values = value.map(term => boundedText(term, length))
      if (values.some(term => !term)) throw new Error('Empty sticker term')
      out[key] = [...new Set(values)]
    } else throw new Error('Unknown sticker field')
  }
  return out
}
export type AgentStickerHost = {
  owner: string; rpc: StickerRpc; checkActor(): Promise<void>
  message(chat: string, reference: string): Promise<StickerRequestMessage & { file_item_id?: string | null }>
  prepare(source: StickerRequestMessage & { file_item_id?: string | null }): Promise<{ picture: Record<string, unknown>; recheck(): Promise<void> }>
}
const authorize = async (host: AgentStickerHost, args: Record<string, unknown>, action: StickerWriteAction, source?: StickerRequestMessage) => {
  await host.checkActor()
  if (typeof args.chat_id !== 'string' || typeof args.owner_request_message_id !== 'string') throw new Error('A readable owner request message is required; direct turns without a message ID cannot write stickers')
  const request = await host.message(args.chat_id, args.owner_request_message_id)
  assertStickerOwnerRequest(request, host.owner, action, source)
}
export async function saveAgentSticker(host: AgentStickerHost, raw: unknown, importId: string) {
  const args = object(raw)
  if (Object.keys(args).some(key => !['chat_id', 'owner_request_message_id', 'source_message_id', 'metadata'].includes(key))) throw new Error('Unknown sticker_save argument')
  if (typeof args.chat_id !== 'string' || typeof args.source_message_id !== 'string') throw new Error('A visible source message is required, not a URL or file path')
  await host.checkActor()
  const source = await host.message(args.chat_id, args.source_message_id)
  if (!source.file_item_id) throw new Error('Only a visible, stored image message can be saved')
  await authorize(host, args, 'save', source)
  const metadata = stickerMetadata(args.metadata ?? {})
  const prepared = await host.prepare(source)
  // Re-read visibility and the pointer after decoding, before publishing a private copy.
  const fresh = await host.message(args.chat_id, args.source_message_id)
  if (fresh.id !== source.id || fresh.file_item_id !== source.file_item_id || fresh.content !== source.content) throw new Error('The source changed; nothing was saved')
  await prepared.recheck()
  await authorize(host, args, 'save', fresh)
  await host.checkActor()
  const key = id(importId)
  const result = await host.rpc('import_my_sticker_batch', { p_items: [{ id: key, name: 'sticker', tags: [], collection_id: null, ...prepared.picture, ...metadata }] }).catch(async () => {
    await host.checkActor()
    const receipts = await host.rpc('check_my_sticker_imports', { p_ids: [key] })
    if (!Array.isArray(receipts) || receipts.length !== 1) throw new Error(`Sticker save ${key} is unconfirmed; check library before retrying`)
    return receipts
  })
  if (!Array.isArray(result) || result.length !== 1) throw new Error('Sticker save unconfirmed; check library before retrying')
  const receipt = object(result[0])
  if (receipt.id !== key || !['imported', 'duplicate', 'full', 'invalid'].includes(String(receipt.status))) throw new Error('Invalid sticker save receipt')
  return { id: key, status: receipt.status, ...(receipt.status === 'duplicate' ? { existing_id: id(receipt.existing_id) } : {}) }
}
export async function manageAgentStickers(host: AgentStickerHost, raw: unknown) {
  const args = object(raw)
  if (Object.keys(args).some(key => !['chat_id', 'owner_request_message_id', 'operations', 'deleted'].includes(key))) throw new Error('Unknown sticker_manage argument')
  await host.checkActor()
  if (args.deleted === true) {
    if (args.operations !== undefined) throw new Error('List deleted stickers separately from a change')
    const deleted: Record<string, unknown>[] = []
    let cursor: Record<string, unknown> | null = null
    const seen = new Set<string>()
    do {
      await host.checkActor()
      const page = object(await host.rpc('list_my_sticker_page', { p_view: 'deleted', p_collection: null, p_query: '',
        p_before_at: cursor?.before_at ?? null, p_before_id: cursor?.before_id ?? null }))
      await host.checkActor()
      if (!Array.isArray(page.items) || page.items.length > 24 || deleted.length + page.items.length > 240) throw new Error('Invalid recovery page')
      for (const raw of page.items) {
        const row = object(raw), key = id(row.id)
        if (seen.has(key) || !Number.isSafeInteger(row.revision) || (row.revision as number) < 1 || typeof row.deleted_at !== 'string' ||
            typeof row.expires_at !== 'string' || !Number.isFinite(Date.parse(row.deleted_at)) || !Number.isFinite(Date.parse(row.expires_at))) throw new Error('Invalid recovery entry')
        seen.add(key)
        deleted.push({ id: key, name: boundedText(row.name, 64), revision: row.revision, deleted_at: row.deleted_at, expires_at: row.expires_at })
      }
      cursor = page.next === null ? null : object(page.next)
      if (cursor && (page.items.length === 0 || typeof cursor.before_at !== 'string' || !Number.isFinite(Date.parse(cursor.before_at)))) throw new Error('Invalid recovery cursor')
      if (cursor) id(cursor.before_id)
    } while (cursor)
    return { deleted, recovery_days: 7 }
  }
  if (!Array.isArray(args.operations) || !args.operations.length || args.operations.length > 20) throw new Error('Use 1 to 20 sticker operations')
  const results = []
  for (const raw of args.operations) {
    const op = object(raw), key = id(op.id), revision = op.revision
    if (!Number.isSafeInteger(revision) || (revision as number) < 1 || !['update', 'delete', 'restore'].includes(String(op.action))) throw new Error('Invalid revision or operation')
    if (Object.keys(op).some(key => !['id', 'revision', 'action', 'patch'].includes(key))) throw new Error('Unknown sticker operation field')
    const action = op.action as 'update' | 'delete' | 'restore'
    await authorize(host, args, action)
    const patch = action === 'update' ? stickerMetadata(op.patch) : undefined
    if (action !== 'update' && op.patch !== undefined) throw new Error('Patch only belongs to update')
    await host.checkActor()
    const response = await host.rpc(action === 'update' ? 'patch_my_sticker' : action === 'delete' ? 'remove_my_sticker' : 'restore_my_sticker',
      { p_id: key, p_revision: revision, ...(patch ? { p_patch: patch } : {}) })
    const receipt = typeof response === 'string' ? { status: response } : object(response)
    if ('id' in receipt && receipt.id !== key) throw new Error('Invalid sticker change receipt')
    if (!['ok', 'restored', 'missing', 'conflict', 'full', 'duplicate', 'expired', 'invalid'].includes(String(receipt.status))) throw new Error('Sticker change unconfirmed')
    results.push({ id: key, action, status: receipt.status, ...('revision' in receipt ? { revision: receipt.revision } : {}),
      ...(receipt.status === 'duplicate' ? { existing_id: id(receipt.existing_id) } : {}), ...(action === 'delete' && receipt.status === 'ok' ? { restore_id: key, revision: (revision as number) + 1, recovery_days: 7 } : {}) })
  }
  return { results, recovery_days: 7 }
}
export type StickerScaler = (bytes: Uint8Array, mime: string, options: { fit: 'edge'; max: number; type: 'image/webp'; quality: number }) => Promise<{ bytes: Uint8Array; type: string }>
export async function prepareAgentStickerImage(file: Blob, scale: StickerScaler) {
  if (!file.size || file.size > 4 * 1024 * 1024) throw new Error('Sticker source exceeds 4 MiB')
  const bytes = new Uint8Array(await file.arrayBuffer()), size = imagePixelSize(bytes)
  if (!size || size.width > 4096 || size.height > 4096 || size.width * size.height > 2048 * 2048) throw new Error('Invalid or oversized sticker image')
  const mime = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x47 ? 'image/gif' : 'image/webp'
  if (sourceFrames(bytes, mime) > 1) throw new Error('This agent host cannot preserve animated stickers; save the animation from the Favorites picker instead')
  const encode = async (edges: number[], maxBytes: number) => {
    for (const max of edges) {
      const result = await scale(bytes, mime, { fit: 'edge', max, type: 'image/webp', quality: 0.8 })
      const dim = imagePixelSize(result.bytes)
      if (!['image/png', 'image/webp'].includes(result.type) || !dim || dim.width > max || dim.height > max) throw new Error('Invalid sticker raster')
      if (result.bytes.length <= maxBytes) {
        let binary = ''; for (const byte of result.bytes) binary += String.fromCharCode(byte)
        return { b64: btoa(binary), type: result.type }
      }
    }
    throw new Error('Sticker cannot be made small enough')
  }
  const picture = await encode([512, 240, 128], 262144), thumb = await encode([96, 64, 48], 12288)
  return { picture_b64: picture.b64, picture_type: picture.type, thumbnail_b64: thumb.b64, thumbnail_type: thumb.type }
}
