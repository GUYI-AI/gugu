import { afterEach, expect } from 'vitest'

// @@@no-real-backend — unit tests have no Supabase backend; this file stands in for it.
//
// Stores read their data when a component mounts (flood adjustments, contact groups, settings, widgets…), and most
// component tests never asked for that data. Those reads used to go to the dummy address (supabase.test.local,
// vitest.config.ts) and fail somewhere out of sight; on macOS a `.local` name goes to mDNS, so each one also hung until the
// egress's 30 s deadline. A client a test forgot to mock did the same and then failed with whatever the code says when the
// backend errors ("Could not verify conversation membership", 7 tests × 27 s on a macOS CI run).
//
// So the backend here answers the reads stores make on their own with what an account with nothing has: no rows. Anything
// else is refused at once with a 400 that says why, and the test fails after it with what was asked, the test file and the
// files this worker ran before it (test files share a worker, @@@shared-worker) — the code under test may catch the
// refusal and say something else (supabase-js returns it as an `error`). A test that stubs fetch or the egress replaces
// all of this.

/**
 * Tables stores read on their own, answered with no rows. Not people, conversations or messages (users, chats,
 * messages_view): they are what a render test is about, so a test fakes them where they are read, and one that forgot
 * is refused rather than drawn empty.
 */
const EMPTY_TABLES = new Set([
  'agent_flood_adjustments', 'contact_groups', 'user_settings', 'widgets',
  'active_friendships', 'agent_model_selections', 'gugu_runtime_capability_policy', 'contact_overrides',
  'contact_group_members',
])
/** Read-only functions that answer rows, answered with none. */
const EMPTY_RPCS = new Set(['message_search_as', 'my_app_agent', 'list_my_mounts', 'get_agent_presence_batch', 'list_topics_of_chat',
  'group_bots', 'my_bots', 'my_blocks', 'my_report_results'])
/** Read-only functions that answer one value, answered with none. */
const NULL_RPCS = new Set(['ip_region_of'])

type WorkerFiles = { files: string[]; refused: Error[] }
const worker = (globalThis as { __guguWorkerFiles?: WorkerFiles }).__guguWorkerFiles ??= { files: [], refused: [] }
worker.refused.length = 0
const file = expect.getState().testPath ?? '(unknown file)'
if (worker.files.at(-1) !== file) worker.files.push(file)

function noRows(request: Request, path: string): Response | null {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const table = /^\/rest\/v1\/([a-z_]+)$/.exec(path)?.[1]
  if (table && EMPTY_TABLES.has(table) && (request.method === 'GET' || request.method === 'HEAD')) {
    // One row asked for (`.single()`): PostgREST's answer when there is none.
    if (request.headers.get('accept')?.includes('vnd.pgrst.object')) {
      return json(406, { code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'JSON object requested, multiple (or no) rows returned' })
    }
    return json(200, [])
  }
  const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(path)?.[1]
  if (rpc && EMPTY_RPCS.has(rpc) && request.method === 'POST') return json(200, [])
  if (rpc && NULL_RPCS.has(rpc) && request.method === 'POST') return json(200, null)
  // The account's uploads still on their way: none.
  if (path === '/functions/v1/attachments/pending' && request.method === 'POST') return json(200, { uploads: [] })
  return null
}

const guarded = Symbol.for('gugu.no-real-backend')
const current = globalThis.fetch as typeof globalThis.fetch & { [guarded]?: true }
if (!current[guarded]) {
  const real = current
  const backend = () => [process.env.GUGU_SUPABASE_URL, process.env.VITE_SUPABASE_URL]
    .filter((url): url is string => !!url).map(url => new URL(url).origin)
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : 'url' in input ? input.url : input.href)
    if (!backend().includes(url.origin)) return real(input, init)
    const request = new Request(input, init)
    // Visible controls read only their own meters on mount. Give the empty
    // test account no ceilings; tests of capacity supply their own results.
    if (url.pathname === '/rest/v1/rpc/resource_usage' && request.method === 'POST') {
      const body = await request.json() as { p_group?: string; p_keys?: string[]; p_scope?: string }
      const keys = body.p_keys ?? (body.p_group ? ['group_members', 'group_agents', 'group_bots'] : ['agent_total'])
      const items = keys.map(key => ({
        key, label: key, unit: key.endsWith('_bytes') ? 'bytes' : 'count', used: 0, reserved: 0, limit: null,
        shared: body.p_scope === 'shared', observe_only: false, overage: 0, resets_at: null, warning: false, message: null,
      }))
      return Response.json({ group_id: body.p_group ?? null, evaluated_at: new Date().toISOString(), expires_at: null, items })
    }
    const answer = noRows(request, url.pathname)
    if (answer) return answer
    const before = worker.files.slice(-11, -1)
    const query = decodeURIComponent(url.search).slice(0, 600)
    const refused = new Error(`A unit test sent a real request to the Supabase backend: ${request.method} ${url.pathname}${query}. `
      + 'Mock the client (or the module) that made it. '
      + `Test file: ${worker.files.at(-1)}. This worker ran before it: ${before.length ? before.join(', ') : 'nothing'}.`)
    worker.refused.push(refused)
    // Answered, not thrown: a client asks again after a failed fetch (with backoff), not after an answer it was refused.
    return new Response(JSON.stringify({ code: 'NO_UNIT_TEST_BACKEND', message: refused.message }),
      { status: 400, headers: { 'content-type': 'application/json' } })
  }) as typeof globalThis.fetch & { [guarded]?: true }
  fetch[guarded] = true
  globalThis.fetch = fetch
}

afterEach(() => {
  const refused = worker.refused.splice(0)
  if (refused.length) throw refused[0]
})
