import { isRenderableImage } from './imageMime.mjs'

/**
 * gugu#4903 The album a send of several files is drawn as, declared by its sender before the send's first row
 * (gugu-supabase 20261207150000_send_group_layout): one entry per file, in send order. An image carries its pixel size
 * when its sender could read it; a file is drawn as a file row, whose box is fixed. Every row of the send carries it, so
 * a reader draws the whole album from the first row it has and fills each place as its file arrives.
 */
export type SendGroupLayoutEntry = { kind: 'image'; width?: number; height?: number } | { kind: 'file' }
export type SendGroupLayout = readonly SendGroupLayoutEntry[]

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0

/** The entry of one file: an image (drawn as a picture, as the album tiles it) with its size when known, else a file. */
export function sendGroupLayoutEntry(name: string, mimeType: string | null | undefined, size?: { width: number; height: number } | null): SendGroupLayoutEntry {
  if (!isRenderableImage(name, mimeType ?? undefined)) return { kind: 'file' }
  return size && positive(size.width) && positive(size.height) ? { kind: 'image', width: size.width, height: size.height } : { kind: 'image' }
}

/** The database checks the shape (messages_send_group_layout_shape); a row whose layout still does not parse is a broken row. */
export function sendGroupLayoutFromRow(value: unknown): SendGroupLayout | null {
  if (value === null || value === undefined) return null
  if (!Array.isArray(value) || value.length < 2 || value.length > 10) throw new Error('send_group_layout is not 2 to 10 entries')
  return value.map((entry: unknown): SendGroupLayoutEntry => {
    const { kind, width, height } = (entry ?? {}) as Record<string, unknown>
    if (kind === 'file' && width === undefined && height === undefined) return { kind: 'file' }
    if (kind === 'image' && width === undefined && height === undefined) return { kind: 'image' }
    if (kind === 'image' && positive(width) && positive(height)) return { kind: 'image', width, height }
    throw new Error(`send_group_layout entry does not parse: ${JSON.stringify(entry)}`)
  })
}

/** How a sender's client calls a chat RPC; each runtime passes its own (renderer, desktop agent host, phone runtime). */
export type ChatRpc = (name: string, args: Record<string, unknown>) => Promise<unknown>

/** Declares a send's layout before its first file commits. The same declaration again is a no-op on the server. */
export async function declareSendGroup(rpc: ChatRpc, send: { id: string; senderUserId: string; layout: SendGroupLayout }): Promise<void> {
  await rpc('send_group_declare', { p_send_group_id: send.id, p_sender_user_id: send.senderUserId, p_layout: send.layout })
}
