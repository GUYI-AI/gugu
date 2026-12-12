import { bracketedMention } from './markdownLiteral'

/** Read the host's finished App operation for display. The provider keeps the original input. */
const OPEN = '<gugu_human_tool_result>'
const CLOSE = '</gugu_human_tool_result>'
const INSTRUCTIONS = 'This is the actual outcome of the original human request. Pending was not approval. Continue only the corresponding work.'
const PICTURES = 'Read the attached local pictures to inspect the result:'

type Picture = { label: string; file_path: string }
type HumanToolResult = { tool: string; result?: Record<string, unknown> | null; pictures?: Picture[] }

/** One wire format for the outbox and the historical reader. Bare XML examples are ordinary messages. */
export function humanToolResultText(json: string, pictures?: readonly Picture[]): string {
  const lines = [OPEN, json, CLOSE, INSTRUCTIONS]
  if (pictures?.length) lines.push(PICTURES, ...pictures.map(p => bracketedMention(p.label, p.file_path)))
  return lines.join('\n')
}

export function readHumanToolResult(text: string): HumanToolResult | undefined {
  if (!text.startsWith(OPEN)) return undefined
  const source = text.replaceAll('\r\n', '\n').trimEnd()
  const json = source.split('\n', 2)[1]
  if (!json) return undefined
  let payload: HumanToolResult & { state?: unknown; request_id?: unknown }
  try { payload = JSON.parse(json) } catch { return undefined }
  if (payload?.state !== 'finished' || typeof payload.request_id !== 'string' || !payload.request_id
    || typeof payload.tool !== 'string' || !payload.tool.startsWith('app_')) return undefined
  const pictures = payload.pictures
  if (pictures !== undefined && (!Array.isArray(pictures) || pictures.some(p =>
    typeof p?.label !== 'string' || typeof p.file_path !== 'string' || !p.file_path))) return undefined
  return source === humanToolResultText(json, pictures) ? payload : undefined
}

/** An older host may have cut the JSON or its trailer at the outline limit. Only match the host's wire header there. */
export function isHumanToolResultPreview(text: string, limit: number): boolean {
  if (!text.startsWith(OPEN)) return false
  return !!readHumanToolResult(text) || ([...text].length === limit
    && /^<gugu_human_tool_result>\r?\n\{"tool":"app_[a-z_]+","request_id":"[^"\r\n]+","state":"finished","result":/.test(text))
}
