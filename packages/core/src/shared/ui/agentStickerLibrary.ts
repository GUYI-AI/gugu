// The host owns RPC authentication. These operations never accept an owner or a gallery ID from a tool caller.
export type StickerRpc = (op: string, body: Record<string, unknown>) => Promise<unknown>
type ObjectRow = Record<string, unknown>
const record = (value: unknown): ObjectRow => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid personal sticker response')
  return value as ObjectRow
}
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hasControlCharacter = (value: string) => [...value].some(char => {
  const code = char.charCodeAt(0)
  return code < 32 || code === 127
})
const stickerLabel = (value: unknown): value is string => typeof value === 'string' &&
  value.length > 0 && [...value].length <= 64 && !hasControlCharacter(value) &&
  !/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(value)
export function assertActiveStickerOwner(row: unknown, agent: string, owner: string) {
  const entry = row && typeof row === 'object' ? (row as ObjectRow) : null
  if (!agent || !owner || !entry || entry.id !== agent || entry.type !== 'agent' || entry.owner_user_id !== owner) {
    throw new Error('The current Agent is not bound to the signed-in sticker owner')
  }
}

export async function readAgentSticker(rpc: StickerRpc, selectedId: string): Promise<File> {
  if (!idPattern.test(selectedId)) throw new Error('Choose a personal sticker_id from sticker_catalog')
  const raw = record(await rpc('read_my_sticker', { p_id: selectedId }))
  const { id, picture_type: mime, picture_b64: b64 } = raw
  if (id !== selectedId) throw new Error('The sticker changed during selection; list it again')
  if ((mime !== 'image/png' && mime !== 'image/webp') || typeof b64 !== 'string' || b64.length > 349528 ||
      b64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error('Invalid saved sticker bytes')
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
  const tag = (start: number, count: number) => String.fromCharCode(...bytes.subarray(start, start + count))
  if (bytes.length > 262144 || (mime === 'image/png'
    ? tag(0, 8) !== '\x89PNG\r\n\x1a\n'
    : tag(0, 4) !== 'RIFF' || tag(8, 4) !== 'WEBP')) throw new Error('Invalid saved sticker format')
  return new File([bytes], mime === 'image/png' ? 'sticker.png' : 'sticker.webp', { type: mime })
}

export function stickerIdForSend(args: Record<string, unknown>) {
  if (args.sticker_format !== undefined) throw new Error('message_send: built-in stickers are no longer available')
  const selected = args.sticker_id
  if (selected === undefined) return undefined
  if (typeof selected !== 'string' || !idPattern.test(selected)) throw new Error('message_send: use a personal sticker_id from sticker_catalog')
  if (args.whisper === true || ['reuse_sticker_from', 'file', 'file_path', 'files', 'file_name', 'mime_type', 'folder', 'stamp', 'temporary', 'read_only'].some(key => args[key] !== undefined)) {
    throw new Error('message_send: use sticker_id by itself as an ordinary group image, without whisper or file options')
  }
  return selected
}

export async function searchAgentStickers(rpc: StickerRpc, query = '') {
  if (typeof query !== 'string' || [...query].length > 240) throw new Error('Sticker query is too long')
  const terms = [...new Set(query.trim().split(/\s+/u).filter(Boolean))]
  if (!terms.length) {
    const page = record(await rpc('list_my_sticker_page', { p_view: 'all', p_query: '', p_before_at: null, p_before_id: null }))
    if (!Array.isArray(page.items) || page.items.length > 24) throw new Error('Invalid sticker page')
    return { candidates: page.items.map(raw => {
      const row = record(raw)
      if (typeof row.id !== 'string' || !idPattern.test(row.id) || !stickerLabel(row.name) || !Number.isSafeInteger(row.revision) || (row.revision as number) < 1) throw new Error('Invalid sticker candidate')
      return { id: row.id, name: row.name, usage_scenarios: [], revision: row.revision }
    }), more: page.next !== null }
  }
  if (terms.length > 12 || terms.some(term => [...term].length > 80)) throw new Error('Use up to 12 search terms of 80 characters')
  const rows = await rpc('search_my_stickers', { p_terms: terms, p_limit: 6 })
  if (!Array.isArray(rows) || rows.length > 6) throw new Error('Invalid sticker search response')
  return { candidates: rows.map(value => {
    const row = record(value)
    if (typeof row.id !== 'string' || !idPattern.test(row.id) || !stickerLabel(row.name) ||
      typeof row.description !== 'string' || [...row.description].length > 512 || !Array.isArray(row.usage_scenarios) ||
      !Number.isSafeInteger(row.revision) || (row.revision as number) < 1 || row.usage_scenarios.length > 8 || row.usage_scenarios.some(x => typeof x !== 'string' || [...x].length > 80)) throw new Error('Invalid sticker candidate')
    return { id: row.id, name: row.name, description: row.description, usage_scenarios: row.usage_scenarios, revision: row.revision }
  }), more: false }
}
