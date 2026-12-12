/** Read the host's finished App operation for display. The provider keeps the original input. */
const OPEN = '<gugu_human_tool_result>'
const CLOSE = '</gugu_human_tool_result>'
const INSTRUCTIONS = 'This is the actual outcome of the original human request. Pending was not approval. Continue only the corresponding work.'
const PICTURES = 'Read the attached local pictures to inspect the result:'

type HumanToolResult = { tool: string; result?: Record<string, unknown> | null }

export function readHumanToolResult(text: string): HumanToolResult | undefined {
  if (!text.startsWith(OPEN)) return undefined
  const [opening, json, closing, instructions, pictures] = text.trimEnd().split(/\r?\n/, 5)
  if (opening !== OPEN || !json || closing !== CLOSE) return undefined
  // A person quoting a result and adding their own words is still speaking.
  if (instructions !== undefined && instructions !== INSTRUCTIONS) return undefined
  if (pictures !== undefined && pictures !== PICTURES) return undefined
  let payload: HumanToolResult & { state?: unknown; request_id?: unknown }
  try { payload = JSON.parse(json) } catch { return undefined }
  if (payload?.state !== 'finished' || typeof payload.request_id !== 'string' || !payload.request_id
    || typeof payload.tool !== 'string' || !payload.tool.startsWith('app_')) return undefined
  return payload
}

/** An older host may have cut the JSON or its trailer at the outline limit. Only match the host's wire header there. */
export function isHumanToolResultPreview(text: string, limit: number): boolean {
  if (!text.startsWith(OPEN)) return false
  return !!readHumanToolResult(text) || ([...text].length === limit
    && /^<gugu_human_tool_result>\r?\n\{"tool":"app_[a-z_]+","request_id":"[^"\r\n]+","state":"finished","result":/.test(text))
}
