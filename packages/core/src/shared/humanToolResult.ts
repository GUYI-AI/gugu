import { bracketedMention } from './markdownLiteral'

/** Read the host's finished App operation for display. The provider keeps the original input. */
const OPEN = '<gugu_human_tool_result>'
const CLOSE = '</gugu_human_tool_result>'
const INSTRUCTIONS = 'This is the actual outcome of the original human request. Pending was not approval. Continue only the corresponding work.'
const PICTURES = 'Read the attached local pictures to inspect the result:'

type Picture = { label: string; file_path: string }
type Delivery = { tool: string; request_id: string; result?: unknown; pictures_error?: string; pictures?: Picture[] }
type HumanToolResult = Delivery & { state: 'finished'; result?: Record<string, unknown> | null }

/** Older stored file mentions escaped brackets and backslashes only. Never accept arbitrary trailing text. */
const legacyLabel = (label: string) => label.replace(/[\\[\]]/g, '\\$&')

/** The outbox and historical reader share the field order, JSON escaping and picture references. */
export function humanToolResultText({ tool, request_id, result, pictures_error, pictures }: Delivery, encodeLabel?: (label: string) => string): string {
  const json = JSON.stringify({ tool, request_id, state: 'finished', result, pictures_error, pictures }).replaceAll('<', '\\u003c')
  const lines = [OPEN, json, CLOSE, INSTRUCTIONS]
  if (pictures?.length) lines.push(PICTURES, ...pictures.map(p => bracketedMention(p.label, p.file_path, encodeLabel)))
  return lines.join('\n')
}

function validPictures(pictures: unknown): boolean {
  return pictures === undefined || (Array.isArray(pictures) && pictures.every(p =>
    typeof p?.label === 'string' && typeof p.file_path === 'string' && p.file_path.length > 0))
}

export function readHumanToolResult(text: string): HumanToolResult | undefined {
  if (!text.startsWith(OPEN)) return undefined
  const source = text.replaceAll('\r\n', '\n').trimEnd()
  const json = source.split('\n', 2)[1]
  if (!json) return undefined
  let payload: HumanToolResult
  try { payload = JSON.parse(json) } catch { return undefined }
  if (payload?.state !== 'finished' || typeof payload.request_id !== 'string' || !payload.request_id
    || typeof payload.tool !== 'string' || !payload.tool.startsWith('app_') || !validPictures(payload.pictures)) return undefined
  // Labels may themselves contain CRLF. The JSON stores them escaped, but the mention uses real line breaks.
  const matches = (encode?: (label: string) => string) => source === humanToolResultText(payload, encode).replaceAll('\r\n', '\n')
  return matches() || (payload.pictures?.length && matches(legacyLabel)) ? payload : undefined
}

/** An older host may have cut the JSON or its trailer at the outline limit. Only match the host's wire header there. */
export function isHumanToolResultPreview(text: string, limit: number): boolean {
  if (!text.startsWith(OPEN)) return false
  return !!readHumanToolResult(text) || ([...text].length === limit
    && /^<gugu_human_tool_result>\r?\n\{"tool":"app_[a-z_]+","request_id":"[^"\r\n]+","state":"finished","result":/.test(text))
}
