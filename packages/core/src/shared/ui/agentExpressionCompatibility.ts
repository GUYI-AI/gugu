type ExpressionWriteRpc = 'sticker_reshare_as'
type ExpressionRpcFault = {
  status: 404
  code: 'PGRST202'
  rpc: ExpressionWriteRpc
  message: string
}

function responseBody(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return undefined }
}

/** Carry structured metadata for the additive sticker RPC; transport and domain errors are untouched. */
export function expressionRpcFault(profile: string, name: string, status: number, response: unknown): ExpressionRpcFault | undefined {
  if (profile !== 'chat' || status !== 404 || name !== 'sticker_reshare_as') return
  const parsed = responseBody(response)
  if (!parsed || typeof parsed !== 'object' || !('code' in parsed) || parsed.code !== 'PGRST202'
    || !('message' in parsed) || typeof parsed.message !== 'string') return
  return { status, code: parsed.code, rpc: name, message: parsed.message }
}

/** A missing method is a structured old-backend error, not a text match on an arbitrary transport failure. */
export function expressionBackendError(error: unknown, rpc: ExpressionWriteRpc): unknown {
  if (!(error instanceof Error)) return error
  const fault = (error as Error & { expressionRpcFault?: ExpressionRpcFault }).expressionRpcFault
  if (fault?.status !== 404 || fault.code !== 'PGRST202' || fault.rpc !== rpc) return error
  const prefix = `Could not find the function chat.${rpc}`
  if (!fault.message.startsWith(prefix)) return error
  const suffix = fault.message.slice(prefix.length)
  if (!/^\([^()]*\) in the schema cache$/.test(suffix) && suffix !== ' without parameters in the schema cache') return error
  return new Error('Agent sticker reuse is unavailable on this server. Ask the administrator to install the sticker reuse migration and refresh the API schema. No sticker or plain message was sent.', { cause: error })
}
