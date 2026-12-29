// @@@failure-replay - a model provider that fails the way a corpus case says, for the failure benchmark (corpus.json).
// node replay-provider.mjs <port> <corpus.json> <case-file> [log]
// Every model request reads <case-file>: a case id answers as that case; empty or missing answers normally. /v1/models
// always answers, so the app can add this address as a custom model. Anthropic (/v1/messages) and OpenAI (/v1/responses,
// /v1/chat/completions) shapes alike. A case is { replay: { kind: 'http', status, headers?, body } | { kind: 'stream-cut' }
// | { kind: 'hang' } }; its body goes out byte for byte (a string as is, anything else as JSON).
import http from 'node:http'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const [port, corpusPath, caseFile, logPath] = [Number(process.argv[2]), process.argv[3], process.argv[4], process.argv[5]]
const cases = new Map(JSON.parse(readFileSync(corpusPath, 'utf8')).cases.map(c => [c.id, c]))
let served = 0

const armed = () => {
  const id = existsSync(caseFile) ? readFileSync(caseFile, 'utf8').trim() : ''
  if (!id) return null
  const found = cases.get(id)
  if (!found?.replay) throw new Error(`case ${id} has no replay`)
  return found
}

const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const [type, data] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
}

function anthropicStart(res, id, model) {
  sse(res, [
    ['message_start', { message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }],
    ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'OK' } }],
  ])
}

function anthropicOk(res, id, model) {
  anthropicStart(res, id, model)
  for (const [type, data] of [['content_block_stop', { index: 0 }], ['message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 2 } }], ['message_stop', {}]]) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  res.end()
}

function openaiOk(res, url, model) {
  res.writeHead(200, { 'content-type': 'application/json' })
  if (url.startsWith('/v1/chat/completions')) {
    return res.end(JSON.stringify({ id: `chatcmpl-${++served}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } }))
  }
  return res.end(JSON.stringify({ id: `resp_${++served}`, object: 'response', status: 'completed', model,
    output: [{ type: 'message', id: `msg_${served}`, role: 'assistant', content: [{ type: 'output_text', text: 'OK', annotations: [] }] }] }))
}

function replay(res, req, found) {
  const r = found.replay
  if (r.kind === 'hang') return
  if (r.kind === 'stream-cut') {
    if (req.url.startsWith('/v1/messages')) anthropicStart(res, `msg_cut_${++served}`, 'mock-opus')
    else { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: response.created\ndata: {"type":"response.created","response":{"id":"resp_cut","status":"in_progress"}}\n\n') }
    setTimeout(() => res.socket?.destroy(), 200)
    return
  }
  // x-should-retry: false makes the engines give up at once instead of backing off for minutes; a case may say otherwise.
  res.writeHead(r.status, { 'content-type': 'application/json', 'x-should-retry': 'false', ...(r.headers ?? {}) })
  res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body))
}

http.createServer((req, res) => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    const url = req.url ?? ''
    if (url.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ object: 'list', data: [{ type: 'model', object: 'model', id: 'mock-opus', display_name: 'Mock Opus',
        created_at: '2026-01-01T00:00:00Z', created: 1767225600, owned_by: 'replay' }], has_more: false, first_id: 'mock-opus', last_id: 'mock-opus' }))
    }
    if (url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"input_tokens":10}') }
    const model = (() => { try { return JSON.parse(body).model ?? 'mock-opus' } catch { return 'mock-opus' } })()
    const found = armed()
    if (logPath) appendFileSync(logPath, `${new Date().toISOString()} ${req.method} ${url} case=${found?.id ?? '-'}\n`)
    if (found) return replay(res, req, found)
    if (url.startsWith('/v1/messages')) return anthropicOk(res, `msg_replay_${Date.now()}_${++served}`, model)
    if (url.startsWith('/v1/responses') || url.startsWith('/v1/chat/completions')) return openaiOk(res, url, model)
    res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}')
  })
}).listen(port, '127.0.0.1', () => console.log(`replay-provider on ${port}`))
