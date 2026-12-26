import { testAttachmentUploads } from '../../../support/attachmentUploadHost'
import { parseMarkdown } from '@gugu/session-shared/markdown/dialect'
import { verifiedFileHandle } from '../../../support/verifiedFileHandle'
import { createHash } from 'node:crypto'
import { mkdtempSync, openAsBlob, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { z } from 'zod'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { getOwnerTimeZoneContext, setOwnerTimeZoneContext } from '../../../../apps/desktop/src/session/shared/core/automations/timezone'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { GUGU_LISTED_TOOLS, registerGuguCatalogTools } from '../../../../apps/desktop/electron/mcp/gugu-catalog-tools'
import { registerGuguAppTools } from '../../../../apps/desktop/electron/mcp/gugu-app-tool'
import { WIDGET_SEND_ARGS } from '../../../../apps/desktop/electron/mcp/gugu-widget-tool'
import { registerGuguSessionTools, SESSION_TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-session-tool'
vi.mock('@gugu/core/shared/mapWithConcurrency', async importOriginal => {
  const actual = await importOriginal<typeof import('@gugu/core/shared/mapWithConcurrency')>()
  return { ...actual, mapWithConcurrency: vi.fn(actual.mapWithConcurrency) }
})
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, openAsBlob: vi.fn(fs.openAsBlob) }
})
vi.hoisted(() => {
  process.env.GUGU_AGENT_ID = 'agent-1'
  process.env.GUGU_ACCESS_TOKEN = `x.${Buffer.from(JSON.stringify({ sub: 'owner-1' })).toString('base64url')}.x`
})
import { mapWithConcurrency } from '@gugu/core/shared/mapWithConcurrency'
// @ts-expect-error — 注入式 MCP server 是无类型 .mjs；运行时 import 可用。
import { assertAgentMessageText, createGuguImServer as createGuguImServerImpl, callTool as callToolImpl, reconcileMentionExpression, resolveRecipientAddresses, restRpc as restRpcImpl, restWriteError, RpcHttpError, appApprovalChatOf, sendAppCardOf, groupDataFileOf, workspaceFileLink, TOOL_DEFS, IN_LIST_BATCH, sendWidgetOf, serveToolsList } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'
import {
  dollarRunBoundaryFixtures,
  markdownStructureBoundaryFixtures,
} from '../lib/markdownMathDelimiterRunFixtures'
import { AttachmentsError, drawImagePreviews } from '../../../../packages/core/src/cloud/attachmentsApi'

// Main registers its image preview drawer at boot; here it never finishes one, so only the send's own requests are seen.
drawImagePreviews({ draw: () => new Promise(() => {}), warn: () => {} })
// The database's refusal of a read (GCR01) as restRpc raises it: its message, then its hint.
const notReadable = new RpcHttpError(400, {
  detail: 'You are not a member of "Group", so you cannot read its messages, topics or members. Ask an owner or admin of "Group" to add you. — chat_not_readable',
})

type Call = unknown[]
// 工作区条目 id 是 uuid(库里按主键查,文件服务的 /:id 也拿它拼),桩也用真 uuid。
const W_DOC = '0d000000-0000-4000-8000-000000000001'
const W_FILE = '0d000000-0000-4000-8000-000000000002'
const W_OTHER = '0d000000-0000-4000-8000-000000000003'
const W_NEW = '0d000000-0000-4000-8000-000000000004'
/** When a put file's content last changed, as the attachments service answers it: the stamp a replacement names. */
const PUT_AT = '2026-12-02T08:00:00.000001+00:00'
const fixtureRoot = mkdtempSync(join(tmpdir(), 'gugu-im-test-'))
afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }))

const TEST_CONTEXT = {
  supabaseUrl: 'https://db.example.test',
  anonKey: '',
  agentId: 'agent-1',
  guguHome: fixtureRoot,
  getAccessToken: async () => process.env.GUGU_ACCESS_TOKEN || '',
}
function splitTestDeps(deps: Record<string, unknown> = {}) {
  const { callSessionHost, transcribeAudio, generateVideo, stickerTestContext, ...injected } = deps
  const context = {
    ...TEST_CONTEXT,
    ...(stickerTestContext as object ?? {}),
    ...(typeof callSessionHost === 'function' ? { runHostAction: (action: object) => callSessionHost(action) } : {}),
    ...(transcribeAudio ? { transcribeAudio } : {}),
    ...(generateVideo ? { generateVideo } : {}),
  }
  return { context, injected }
}
function callTool(name: string, args: Record<string, unknown>, deps: Record<string, unknown> = {}) {
  const value = splitTestDeps(deps)
  return callToolImpl(value.context, name, args, value.injected)
}
// 宿主的计时(trackRequest)是必填的:测试里照产品同样传一个,只是不计。
const passThrough = <T,>(work: Promise<T>): Promise<T> => work
// tools/list 由组装 server 的宿主装(acp-engine-utils),这里照产品同样装一次。
function createGuguImServer(deps: Record<string, unknown> = {}) {
  const value = splitTestDeps(deps)
  const server = createGuguImServerImpl(() => value.context, { trackRequest: passThrough, ...value.injected })
  if (deps.stickerCatalogTest) {
    registerGuguCatalogTools(server, () => [])
    serveToolsList(server, () => value.context, (name: string) => GUGU_LISTED_TOOLS.has(name))
  } else serveToolsList(server, () => value.context)
  return server
}
function restRpc(name: string, body: Record<string, unknown>, profile?: string) {
  return restRpcImpl(TEST_CONTEXT, name, body, profile)
}
// #5828：文件走 file_path，服务端自己读盘，所以测试要造真文件而不是编码串。
let fixtureSeq = 0
function fixtureFile(name: string, bytes: Buffer | string = 'gugu'): string {
  const dir = mkdtempSync(join(fixtureRoot, `f${fixtureSeq++}-`))
  const full = join(dir, name)
  writeFileSync(full, bytes)
  return full
}
function sparseFixture(name: string, size: number): string {
  const full = fixtureFile(name, '')
  truncateSync(full, size)
  return full
}

/** The messages a reply can answer, as messages_by_id_as returns them: by id, or by `#<seq>` within the chat. */
function replyHistory(h: ReturnType<typeof harness>, rows: Array<Record<string, unknown>>) {
  const restRpc = h.deps.restRpc
  h.deps.restRpc = async (name, body, profile) => {
    if (name !== 'messages_by_id_as') return restRpc(name, body, profile)
    h.calls.rpcs.push([name, body])
    const id = String(body.p_id)
    return rows.filter((row) => (id.startsWith('#') ? `#${row.seq}` === id : row.id === id)
      && (!body.p_chat_id || !row.chat_id || row.chat_id === body.p_chat_id))
      .map((row) => ({ thread_root_id: null, ...row }))
  }
}

function harness(members: string[] = [], groupPrompt: string | null = null) {
  let currentGroupPrompt = groupPrompt
  const workspaceRows: Array<Record<string, unknown>> = [
    {
      id: W_DOC,
      chat_id: '00000000-0000-4000-8000-000000000001',
      kind: 'document',
      filename: 'brief.md',
      content_type: 'text/markdown',
      size_bytes: 5,
      pointer: null,
      inline_text: 'hello',
      source_message_ids: ['msg:m1'],
      created_by: 'owner-1',
      created_at: '2026-06-18T00:00:00.000Z',
      updated_at: '2026-06-18T00:00:00.000Z',
    },
    {
      id: W_FILE,
      chat_id: '00000000-0000-4000-8000-000000000001',
      kind: 'file',
      filename: 'deck.pdf',
      content_type: 'application/pdf',
      size_bytes: 123,
      pointer: '00000000-0000-4000-8000-000000000001/owner-1/uuid-deck.pdf',
      inline_text: null,
      source_message_ids: [],
      created_by: 'owner-1',
      created_at: '2026-06-18T00:00:00.000Z',
      updated_at: '2026-06-18T00:00:00.000Z',
    },
    {
      id: W_OTHER,
      chat_id: 'c2',
      kind: 'document',
      filename: 'other.md',
      content_type: 'text/markdown',
      size_bytes: 5,
      pointer: null,
      inline_text: 'other',
      source_message_ids: [],
      created_by: 'owner-1',
      created_at: '2026-06-18T00:00:00.000Z',
      updated_at: '2026-06-18T00:00:00.000Z',
    },
  ]
  const calls: { inserts: Call[]; patches: Call[]; uploads: Call[]; signed: Call[]; removes: Call[]; rpcs: Call[]; openFiles: Call[] } = {
    inserts: [],
    patches: [],
    uploads: [],
    signed: [],
    removes: [],
    rpcs: [],
    openFiles: [],
  }
  let commitError: Error | null = null
  // 回答丢了(服务端已经发出去,回答没到):前 n 次 commit 照样记下那条消息,再抛网络错。
  let lostAnswers = 0
  const commitBodies: Array<Record<string, unknown>> = []
  // attachments/place: the folder's own write (file_put, an App's upload) — what was asked, and the row the server answers.
  const placeBodies: Array<Record<string, unknown>> = []
  let placeError: { status: number; error: string; message: string } | null = null
  // attachments/share: a message naming a folder file — every file message_send sends (a file_path is placed first).
  const shareBodies: Array<Record<string, unknown>> = []
  let shareError: Error | null = null
  // Failures of the next share requests, one each, in order: a TypeError is a lost request, anything else is answered.
  const shareFailures: Error[] = []
  // What place made, as share reads it back to write the message's envelope.
  const placed = new Map<string, { name: string; type: string; size: number; staging?: string }>()
  let staged = 0
  const stagedBytes = new Map<string, Uint8Array>()
  const attachmentRequests: string[] = []
  // The attachments service's three writes, as the server answers them (one function each: the fake stays readable).
  // As the attachments service: `files` is one send of several entries, answered `{ messages }`; one file answers `{ message }`.
  const asSend = (one: (args: Record<string, unknown>) => Promise<Response>) => async (init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    if (!Array.isArray(body.files)) return one(body)
    const messages: unknown[] = []
    for (const args of body.files as Record<string, unknown>[]) {
      const answer = await one(args)
      if (!answer.ok) return answer
      messages.push((await answer.json() as { message: unknown }).message)
    }
    return new Response(JSON.stringify({ messages, uploads: [] }))
  }
  const commitFake = asSend(async (args) => {
    commitBodies.push(args)
    if (commitError) return new Response(JSON.stringify({ error: 'denied', message: commitError.message }), { status: 403 })
    const size = typeof args.size_bytes === 'number' ? args.size_bytes : (stagedBytes.get(String(args.staging_key)) ?? new Uint8Array()).length
    const type = String(args.content_type)
    const row = {
      id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, to_user_ids: args.to_user_ids, thread_root_id: args.thread_root_id ?? null,
      content: `[附件] ${String(args.file_name)} (${type})\n[Size] ${size}\n[Kind] ${type.startsWith('image/') ? 'image' : 'file'}`,
      content_type: 'attachment', file_item_id: `item:${String(args.staging_key)}`, file_blob_id: null,
    }
    // 服务端按消息 id 幂等:同一条重放,回同一行,不再多一条。
    if (!calls.inserts.some(([, existing]) => (existing as Record<string, unknown>).id === row.id)) calls.inserts.push(['messages', row])
    if (lostAnswers > 0) { lostAnswers -= 1; throw new TypeError('fetch failed') }
    return new Response(JSON.stringify({ message: row }))
  })
  const placeFake = async (init?: RequestInit) => {
    const args = JSON.parse(String(init?.body)) as Record<string, unknown>
    placeBodies.push(args)
    if (placeError) return new Response(JSON.stringify({ error: placeError.error, message: placeError.message }), { status: placeError.status })
    const name = String(args.file_name ?? 'brief.md')
    placed.set(String(args.item_id ?? W_NEW), { name, type: String(args.content_type), size: (stagedBytes.get(String(args.staging_key)) ?? new Uint8Array()).length, staging: String(args.staging_key) })
    return new Response(JSON.stringify({ item: {
      id: args.item_id ?? W_NEW, chat_id: args.chat_id ?? '00000000-0000-4000-8000-000000000001', filename: name, path: name,
      kind: /\.(md|json|txt)$/i.test(name) ? 'document' : 'file', content_type: args.content_type, created_by: args.as_user_id,
      updated_at: PUT_AT,
    } }))
  }
  const shareFake = asSend(async (args) => {
    shareBodies.push(args)
    const failure = shareFailures.shift() ?? shareError
    if (failure instanceof TypeError) throw failure
    if (failure instanceof AttachmentsError) return new Response(JSON.stringify({ error: failure.code, message: failure.reason }), { status: failure.status })
    if (shareError) return new Response(JSON.stringify({ error: 'denied', message: shareError.message }), { status: 403 })
    const item = placed.get(String(args.item_id)) ?? { name: 'deck.pdf', type: 'application/pdf', size: 123 }
    const row = {
      id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, to_user_ids: args.to_user_ids, thread_root_id: args.thread_root_id ?? null,
      content: `[附件] ${item.name} (${item.type})\n[Size] ${item.size}\n[Kind] ${item.type.startsWith('image/') ? 'image' : 'file'}`,
      content_type: 'attachment', file_item_id: args.item_id, file_blob_id: null,
      ...(args.is_sticker === true ? { is_sticker: true } : {}),
    }
    calls.inserts.push(['messages', row])
    return new Response(JSON.stringify({ message: row }))
  })
  const attachmentsFetch = (async (url: string, init?: RequestInit) => {
    attachmentRequests.push(url)
    if (url.endsWith('/functions/v1/attachments/pending')) return new Response(JSON.stringify({ uploads: [] }))
    if (url.endsWith('/functions/v1/attachments/upload')) {
      staged += 1
      const key = `staging/owner-1/00000000-0000-4000-8000-${String(staged).padStart(12, '0')}`
      return new Response(JSON.stringify({ staging_key: key, url: 'https://oss.test/', fields: { key }, max_bytes: 25 * 1024 * 1024 }))
    }
    if (url === 'https://oss.test/') {
      const form = init?.body as FormData
      const file = form.get('file') as File
      const bytes = new Uint8Array(await file.arrayBuffer())
      stagedBytes.set(String(form.get('key')), bytes)
      calls.uploads.push(['oss', String(form.get('key')), file.type, Buffer.from(bytes)])
      return new Response(null, { status: 204 })
    }
    // A declared send: the bytes go up after the commit and are finished (checked against the declaration) behind it.
    if (url.endsWith('/functions/v1/attachments/finish')) return new Response(JSON.stringify({ status: 'ready' }))
    if (url.endsWith('/functions/v1/attachments/commit')) return commitFake(init)
    if (url.endsWith('/functions/v1/attachments/place')) return placeFake(init)
    if (url.endsWith('/functions/v1/attachments/share')) return shareFake(init)
    return new Response(JSON.stringify({ error: 'invalid', message: `no fake for ${url}` }), { status: 404 })
  }) as typeof fetch

  const deps = {
    // 显式返回类型:用例里会整体替换 restGet,返回形状各不相同(#6492 去掉 workspace 行之后推断出的联合太窄)。
    restGet: async (path: string): Promise<Array<Record<string, unknown>>> => {
      if (path.includes('active_members') && path.includes('user_id=eq.')) return [{ chat_id: '00000000-0000-4000-8000-000000000001', last_read_seq: 0 }]
      if (path.includes('active_members')) return members.map((user_id) => ({ user_id, role: 'member', listen_mode: 'active' }))
      if (path.includes('chats?id=in')) return [{ id: '00000000-0000-4000-8000-000000000001', name: 'Group', kind: 'group', status: 'active' }]
      if (path.includes('chats?id=eq')) {
        const id = path.match(/chats\?id=eq\.([^&]+)/)?.[1] ?? '00000000-0000-4000-8000-000000000001'
        return [{ id, name: 'Group', kind: 'group', group_prompt: currentGroupPrompt }]
      }
      if (path.includes('users?id=eq')) return [{ gugu_number: 42, display_name: 'Agent', avatar: null, bio: null }]
      if (path.includes('messages_view')) return [{ id: 'm1', seq: 7, content: 'hello', content_type: 'text' }]
      return []
    },
    restInsert: async (table: string, row: Record<string, unknown>) => { calls.inserts.push([table, row]) },
    restPatch: async (path: string, body: Record<string, unknown>) => { calls.patches.push([path, body]) },
    restRpc: async (name: string, body: Record<string, unknown>, _profile?: string): Promise<unknown> => {
      calls.rpcs.push([name, body])
      // @@@5856 chat 的基本事实与成员名单改走**按 actor** 的 DEFINER RPC(MCP 用主人的 JWT,
      // 直连 REST 时 agent 在「主人不在的线」上开的话题一行都读不到)。桩照着服务端的形状答。
      if (name === 'chat_facts') {
        const id = String(body.p_chat_id ?? '00000000-0000-4000-8000-000000000001')
        return [{ id, name: 'Group', kind: 'group', source_chat_id: null, group_prompt: currentGroupPrompt }]
      }
      if (name === 'list_my_chats_as') {
        return [{ chat_id: '00000000-0000-4000-8000-000000000001', public_id: 101, kind: 'group', status: 'active', name: 'Group', role: 'member', listen_mode: 'active', last_message_at: null, last_message_preview: null }]
      }
      if (name === 'list_member_ids') {
        return members.map((user_id) => ({ user_id, role: 'member', listen_mode: 'active' }))
      }
      // #6492 workspace 走 *_as RPC:桩照服务端的形状答(按 p_as_user_id 判,created_by 写 agent 自己)。
      if (name === 'workspace_status_as') {
        const rows = workspaceRows.filter((row) => row.chat_id === body.p_chat_id)
        return [{
          total: rows.length,
          documents: rows.filter((row) => row.kind === 'document').length,
          files: rows.filter((row) => row.kind === 'file').length,
        }]
      }
      if (name === 'workspace_list_as') {
        // 照库里的形状答:筛选、排好序、按 offset/limit 切,只回元数据,每行带筛选后的总数。
        const needle = typeof body.p_name === 'string' ? body.p_name.toLowerCase() : ''
        const matched = workspaceRows.filter((row) => row.chat_id === body.p_chat_id
          && (!body.p_kind || row.kind === body.p_kind)
          && (!needle || (body.p_exact === true ? String(row.filename).toLowerCase() === needle : String(row.filename).toLowerCase().includes(needle))))
        const offset = Number(body.p_offset ?? 0)
        const page = body.p_limit == null ? matched.slice(offset) : matched.slice(offset, offset + Number(body.p_limit))
        return page.map(({ inline_text: _text, ...meta }) => ({ ...meta, total: matched.length }))
      }
      if (name === 'workspace_get_as' || name === 'workspace_delete_as') {
        const row = workspaceRows.find((item) => item.id === body.p_item_id)
        if (!row) throw new Error(`command RPC HTTP 400: workspace item not found: ${String(body.p_item_id)}`)
        return [row]
      }
      if (name === 'workspace_create_document_as' || name === 'workspace_create_file_as') {
        const file = name === 'workspace_create_file_as'
        return [{
          ...workspaceRows[0],
          id: W_NEW,
          chat_id: body.p_chat_id,
          kind: file ? 'file' : 'document',
          filename: file ? body.p_filename : body.p_title,
          pointer: file ? body.p_pointer : null,
          inline_text: file ? null : body.p_content,
          created_by: body.p_as_user_id,
        }]
      }
      return []
    },
    // #7290 gugu-3:附件经 attachments 函数(core 的客户端)—— upload 给表单、表单传到 OSS、commit 发消息。uploads 记成
    // [桶, 暂存键, 类型, 字节](第 4 位是真正传上去的字节,#5828);commit 记进 inserts,正文照服务端那样由信封生成。
    attachmentsEndpoint: async () => ({ supabaseUrl: 'https://db.test', anonKey: 'anon', token: 'token', fetch: attachmentsFetch }),
    resolveFile: async (ref: { message_id: string }) => {
      const message = calls.inserts.map(([, row]) => row as Record<string, unknown>).find(row => row.id === ref.message_id)
      // A message names a folder file: its bytes are what was placed there (a declared whisper's, its staging key).
      const item = String(message?.file_item_id)
      const bytes = stagedBytes.get(placed.get(item)?.staging ?? item.slice('item:'.length))
      return bytes ? verifiedFileHandle(bytes) : { status: 'gone', sha256: null }
    },
  }
  const attachments = testAttachmentUploads(deps.attachmentsEndpoint)
  Object.assign(deps, { attachments })
  return {
    attachments, setGroupPrompt: (v: string | null) => { currentGroupPrompt = v }, failCommit: (error: Error) => { commitError = error }, loseCommitAnswers: (n: number) => { lostAnswers = n }, commitBodies, placeBodies, failPlace: (error: { status: number; error: string; message: string }) => { placeError = error }, shareBodies, failShare: (error: Error) => { shareError = error }, failNextShares: (...errors: Error[]) => { shareFailures.push(...errors) }, attachmentRequests, deps, calls }
}
/**
 * A device that keeps its files publishes into a folder by its id: workspace_mkdir_as answers the folder at a path, made
 * when missing (附件, the attachments folder, included). Every other RPC as the harness answers it.
 */
function withFolderMaking(deps: { restRpc: (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown> }, rpcs: unknown[][]) {
  const restRpc = deps.restRpc
  deps.restRpc = async (name, body, profile) => {
    if (name !== 'workspace_mkdir_as') return restRpc(name, body, profile)
    rpcs.push([name, body])
    return [{ id: `folder:${String(body.p_path)}`, chat_id: body.p_chat_id, kind: 'folder', path: body.p_path }]
  }
}
async function connect(deps: Record<string, unknown>): Promise<Client> {
  const server = createGuguImServer(deps)
  const [ct, st] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1.0.0' })
  await Promise.all([server.connect(st), client.connect(ct)])
  return client
}
function text(r: unknown): string {
  const c = (r as { content?: Array<{ text?: string }> }).content
  return c?.[0]?.text ?? ''
}

describe('generate_video', () => {
  const dm = '00000000-0000-4000-8000-0000000000d1'
  const args = { prompt: 'A paper boat drifting across a pond', durationSeconds: 5 }
  const artifact = {
    type: 'artifact.ready', kind: 'video', index: 0, fileRef: { item_id: W_NEW },
    filename: 'boat.mp4', mimeType: 'video/mp4', durationSeconds: 5,
  }
  /** The agent's private chat with its owner, as open_dm answers it (opened when there is none). */
  function withOwnerChat(h: ReturnType<typeof harness>) {
    const baseRestRpc = h.deps.restRpc as (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>
    const opened: unknown[] = []
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'open_dm') { opened.push(body); return dm }
      return baseRestRpc(name, body, profile)
    }
    return opened
  }

  test('the video always goes to the private chat with the owner, with the transport call identity', async () => {
    const h = harness(['agent-1'])
    const opened = withOwnerChat(h)
    const run = vi.fn(async () => artifact)
    const client = await connect({ ...h.deps, generateVideo: { available: () => true, run } })
    try {
      const result = await client.callTool({
        name: 'generate_video', arguments: args, _meta: { 'claudecode/toolUseId': 'toolu_video_1' },
      })
      expect(result.isError).toBeFalsy()
      expect(opened).toEqual([{ p_target_user_id: 'agent-1' }])
      expect(result.structuredContent).toEqual(artifact)
      expect(JSON.parse(text(result))).toEqual({ ...artifact, link: `gugu-file://${W_NEW}` })
      expect(run).toHaveBeenCalledWith({
        chatId: dm, callId: JSON.stringify(['claude', 'toolu_video_1']), prompt: args.prompt, durationSeconds: 5,
      }, expect.any(AbortSignal))
    } finally {
      await client.close()
    }
  })

  test('passes the chosen model and options through', async () => {
    const h = harness(['agent-1'])
    withOwnerChat(h)
    const run = vi.fn(async () => ({ ...artifact, model: 'video-cheap', price_cny: 0.58 }))
    const client = await connect({ ...h.deps, generateVideo: { available: () => true, run } })
    try {
      const result = await client.callTool({ name: 'generate_video', arguments: { ...args, model: 'video-cheap', options: { ratio: '9:16' } } })
      expect(result.structuredContent).toMatchObject({ model: 'video-cheap', price_cny: 0.58 })
      expect(run).toHaveBeenCalledWith(expect.objectContaining({ model: 'video-cheap', options: { ratio: '9:16' } }), expect.any(AbortSignal))
    } finally {
      await client.close()
    }
  })

  test('does not submit when video generation is unavailable', async () => {
    const h = harness(['agent-1'])
    withOwnerChat(h)
    const run = vi.fn()
    const client = await connect({ ...h.deps, generateVideo: { available: () => false, run } })
    try {
      const result = await client.callTool({ name: 'generate_video', arguments: args })
      expect(result.isError).toBe(true)
      expect(run).not.toHaveBeenCalled()
    } finally {
      await client.close()
    }
  })
})

describe('transcribe_audio', () => {
  const chatId = '00000000-0000-4000-8000-000000000001'
  const input = { audioRef: { item_id: W_FILE } }
  const audio = new Uint8Array([0x52, 0x49, 0x46, 0x46])
  const markdown = new TextEncoder().encode('# Transcript\n\nHello there.\n')

  test('publishes verified audio transcription in its source folder and returns the structured receipt', async () => {
    const h = harness(['agent-1'])
    const source = await verifiedFileHandle(audio, { item_id: W_FILE, chat_id: chatId, file_name: 'interview.wav', content_type: 'audio/wav' })
    const run = vi.fn(async (file: File) => {
      expect(file.name).toBe('interview.wav')
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(audio)
      return markdown
    })
    const client = await connect({ ...h.deps, transcribeAudio: { available: () => true, run }, resolveFile: async () => source })
    try {
      const result = await client.callTool({ name: 'transcribe_audio', arguments: input })
      expect(result.isError).toBeFalsy()
      expect(result.structuredContent).toEqual({
        type: 'artifact.ready', index: 0, kind: 'document', fileRef: { item_id: W_NEW },
        filename: 'interview transcript.md', mimeType: 'text/markdown', sizeBytes: markdown.length,
      })
      expect(JSON.parse(text(result))).toEqual({ ...result.structuredContent as object, link: `gugu-file://${W_NEW}` })
      expect(h.calls.rpcs).toContainEqual(['workspace_get_as', { p_item_id: W_FILE, p_as_user_id: 'agent-1' }])
      expect(h.placeBodies).toEqual([expect.objectContaining({
        chat_id: chatId, as_user_id: 'agent-1', file_name: 'interview transcript.md', content_type: 'text/markdown',
      })])
      expect(h.calls.uploads[0]?.[3]).toEqual(Buffer.from(markdown))
    } finally {
      await client.close()
    }
  })

  test.each([undefined, W_OTHER])('does not publish from a private attachment or a folder mismatch (%s)', async (itemId) => {
    const h = harness(['agent-1'])
    const run = vi.fn()
    const read = vi.fn(async () => verifiedFileHandle(audio, { item_id: itemId, chat_id: chatId, file_name: 'private.wav', content_type: 'audio/wav' }))
    const client = await connect({ ...h.deps, transcribeAudio: { available: () => true, run }, resolveFile: read })
    try {
      const result = await client.callTool({ name: 'transcribe_audio', arguments: { audioRef: { attachment_id: W_FILE } } })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('readable chat folder')
      expect(run).not.toHaveBeenCalled()
      expect(h.placeBodies).toEqual([])
    } finally {
      await client.close()
    }
  })

  test('does not start an audio read when the session has no gateway grant', async () => {
    const h = harness(['agent-1'])
    const run = vi.fn()
    const read = vi.fn()
    const client = await connect({ ...h.deps, transcribeAudio: { available: () => false, run }, resolveFile: read })
    try {
      const result = await client.callTool({ name: 'transcribe_audio', arguments: input })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('unavailable for this session')
      expect(read).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
    } finally {
      await client.close()
    }
  })

  test('does not claim success after the folder rejects publication', async () => {
    const h = harness(['agent-1'])
    h.failPlace({ status: 403, error: 'denied', message: 'Folder write refused' })
    const run = vi.fn(async () => markdown)
    const read = async () => verifiedFileHandle(audio, { item_id: W_FILE, chat_id: chatId, file_name: 'interview.wav', content_type: 'audio/wav' })
    const client = await connect({ ...h.deps, transcribeAudio: { available: () => true, run }, resolveFile: read })
    try {
      const result = await client.callTool({ name: 'transcribe_audio', arguments: input })
      expect(result.isError).toBe(true)
      expect(result.structuredContent).toBeUndefined()
      expect(run).toHaveBeenCalledOnce()
    } finally {
      await client.close()
    }
  })
})
// @@@5856 chat_facts / list_member_ids / list_my_chats_as 是**读**,不是写:kind、成员名单与「我所在的会话」统一走
// SECURITY DEFINER RPC(带 p_as_user_id,见 chatFactsOf 的注释),所以「没有写 RPC」这类断言要把这些读排除掉。
function writeRpcs(rpcs: ReadonlyArray<readonly unknown[]>): unknown[][] {
  return rpcs.filter(([name]) => !['chat_facts', 'list_member_ids', 'list_my_chats_as'].includes(String(name))) as unknown[][]
}
function toolRequiresChatId(schema: Record<string, unknown> | null | undefined): boolean {
  if (!schema) return false
  const properties = schema.properties as Record<string, Record<string, unknown>> | undefined
  return Array.isArray(schema.required) && schema.required.includes('chat_id') && properties?.chat_id !== undefined
}
// gugu-supabase 20261220120000: the database's refusal of a group or topic message that is no reply to someone else's and names no one.
const namesNoOneWords = 'Name the members you need a response from in to_user_ids; to just inform without waking anyone, pass [].'
// #2383 收件人合不合格由库判:从来不是成员的 id,库带 hint recipient_not_member 拒掉整条(gugu-supabase#240)。
const recipientNotMember = (ids: string[]) => restWriteError('INSERT messages', 400,
  JSON.stringify({ code: 'P0001', message: 'recipient_not_member', hint: 'recipient_not_member', details: ids.join(',') }))

describe('the gugu MCP server requires an explicit chat target', () => {
  // @@@5856 名单改走按 actor 的 list_member_ids(裸读 chat_members 用的是主人的 JWT,agent 在
  // 「主人不在的那条线」上一行都读不到),所以「目标只来自 args」这条判据现在看 RPC 的 p_chat_id。
  async function membersTarget(explicitChatId: string) {
    const restGet = vi.fn(async (_path: string) => [])
    const restRpc = vi.fn(async (_name: string, _body: Record<string, unknown>) => [])
    await callTool('message_members', { chat_id: explicitChatId }, { restGet, restRpc })
    expect(restRpc).toHaveBeenCalledTimes(1)
    expect(restRpc.mock.calls[0][0]).toBe('list_member_ids')
    return String((restRpc.mock.calls[0][1] as Record<string, unknown>).p_chat_id)
  }
  test('explicit args.chat_id is the only target input', async () => {
    expect(await membersTarget('explicit-chat')).toBe('explicit-chat')
  })
  test('missing chat_id fails before reads and never consults session or turn state', async () => {
    const restGet = vi.fn(async (_path: string) => [])
    const restRpc = vi.fn(async (_name: string, _body: Record<string, unknown>) => [])
    await expect(callTool('message_members', {}, { restGet, restRpc }))
      .rejects.toThrow('chat_id is required; the gugu MCP server never infers a conversation target')
    expect(restGet).not.toHaveBeenCalled()
    expect(restRpc).not.toHaveBeenCalled()
  })
  // @@@public-id-as-agent: the number resolves as the agent (chat_facts), not through a bare `chats` read judged by the
  // owner's JWT — a topic in a group the agent is in without its owner named no chat by number though its UUID worked.
  test('explicit public_id resolves to the conversation UUID as the agent, at the tool boundary', async () => {
    const restGet = vi.fn(async (_path: string) => [])
    const restRpc = vi.fn(async (name: string, body: Record<string, unknown>) =>
      name === 'chat_facts' && body.p_chat_id === '211983' ? [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', kind: 'topic', public_id: 211983 }] : [])
    await callTool('message_members', { chat_id: '211983' }, { restGet, restRpc })
    expect(restGet).not.toHaveBeenCalled()
    expect(restRpc).toHaveBeenNthCalledWith(1, 'chat_facts', { p_chat_id: '211983', p_as_user_id: 'agent-1' })
    expect(restRpc).toHaveBeenNthCalledWith(2, 'list_member_ids', {
      p_chat_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      p_as_user_id: 'agent-1',
    })
  })
  test('a public_id the agent cannot see fails at the tool boundary and says why', async () => {
    const restRpc = vi.fn(async (_name: string, _body: Record<string, unknown>) => {
      throw new RpcHttpError(400, { detail: 'You cannot read this chat: it does not exist, or you are not a member of it. — chat_not_readable' })
    })
    await expect(callTool('message_members', { chat_id: '999999' }, { restGet: vi.fn(async () => []), restRpc }))
      .rejects.toThrow('You cannot read this chat: it does not exist, or you are not a member of it.')
    expect(restRpc).toHaveBeenCalledTimes(1)
  })
  test('a correct UUID reaches the member lookup unchanged', async () => {
    const chatId = '00000000-0000-4000-8000-000000000001'
    const restGet = vi.fn(async (_path: string) => [])
    const restRpc = vi.fn(async (_name: string, _body: Record<string, unknown>) => [])
    await callTool('message_members', { chat_id: chatId }, { restGet, restRpc })
    expect(restRpc).toHaveBeenNthCalledWith(1, 'list_member_ids', { p_chat_id: chatId, p_as_user_id: 'agent-1' })
  })
  test('a valid UUID copied with surrounding whitespace reaches the member lookup trimmed', async () => {
    const chatId = '00000000-0000-4000-8000-000000000001'
    const restGet = vi.fn(async (_path: string) => [])
    const restRpc = vi.fn(async (_name: string, _body: Record<string, unknown>) => [])
    await callTool('message_members', { chat_id: ` ${chatId} ` }, { restGet, restRpc })
    expect(restRpc).toHaveBeenNthCalledWith(1, 'list_member_ids', { p_chat_id: chatId, p_as_user_id: 'agent-1' })
  })
  test.each(['f88978e6', 'f88978e622fa4bdfaeb70ffdc51b4d8f'])('a shortened or dashless chat id %s is refused before any read', async (chatId) => {
    const restGet = vi.fn(async (_path: string) => [])
    const restRpc = vi.fn(async (_name: string, _body: Record<string, unknown>) => [])
    await expect(callTool('message_members', { chat_id: chatId }, { restGet, restRpc }))
      .rejects.toThrow(`chat_id ${chatId} is a shortened ID`)
    expect(restRpc).not.toHaveBeenCalled()
  })
  test.each([
    '00000000-0000-4000-8000-e000000000001', // an extra e in the last segment, as copied wrong
    '00000000-0000-4000-8000-00000000000',   // a missing one
  ])('a malformed UUID-like chat_id %s is refused before any read', async (chatId) => {
    const restGet = vi.fn(async (_path: string) => [])
    const restRpc = vi.fn(async (_name: string, _body: Record<string, unknown>) => [])
    await expect(callTool('message_members', { chat_id: chatId }, { restGet, restRpc }))
      .rejects.toThrow(`chat_id ${chatId} is not a valid ID`)
    expect(restGet).not.toHaveBeenCalled()
    expect(restRpc).not.toHaveBeenCalled()
  })
  test('lookup resolves a Gugu number through search_users and answers with a typed user: id', async () => {
    const bob = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const restRpc = vi.fn(async (name: string) => (name === 'search_users'
      ? [{ id: bob, display_name: 'Bob', type: 'human', gugu_number: 157330 }]
      : []))
    const restGet = vi.fn(async (path: string) => (path.startsWith('active_friendships?')
      ? [{ user_a_id: 'owner-1', user_b_id: bob }]
      : []))
    const out = await callTool('profile_lookup', { gugu_number: 157330 }, { restRpc, restGet })
    expect(restRpc).toHaveBeenCalledWith('search_users', { p_query: '157330' }, 'identity')
    expect(restGet).toHaveBeenCalledWith(`active_friendships?or=(user_a_id.eq.${bob},user_b_id.eq.${bob})&select=user_a_id,user_b_id`, 'identity')
    expect(JSON.parse(String(out))).toEqual({
      user_id: `user:${bob}`,
      display_name: 'Bob',
      type: 'human',
      gugu_number: 157330,
      is_owner_contact: true,
    })
  })
  test('lookup of a number nobody visible holds fails loud instead of guessing', async () => {
    const restRpc = vi.fn(async () => [{ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', display_name: 'Almost', type: 'agent', gugu_number: 1573301 }])
    const restGet = vi.fn(async () => [])
    await expect(callTool('profile_lookup', { gugu_number: 157330 }, { restRpc, restGet }))
      .rejects.toThrow('no person or agent of your owner with Gugu number 157330 is visible to you')
    expect(restGet).toHaveBeenCalledWith('users?id=eq.owner-1&gugu_number=eq.157330&select=id,display_name,type,gugu_number', 'identity')
  })
  test('chat_id schema points agents at the delivery envelope chat', () => {
    const message = TOOL_DEFS.find((tool: { name: string }) => tool.name === 'message_send')
    expect(message?.schema?.shape?.chat_id?.description).toContain('chat= value from your gugu_delivery envelope')
    expect(message?.schema?.shape?.chat_id?.description).toContain('public_id')
    expect(message?.schema?.shape?.chat_id?.description).not.toContain('exposes conversation ids')
  })
  test('chat-scoped tools require chat_id', () => {
    const cases = [
      ['message_send', { text: 'x' }],
      ['message_send', { text: 'x', reply_to_message_id: 'msg:m1' }],
      ['message_history', {}],
      ['message_members', {}],
      ['message_rules', {}],
    ] as const
    for (const [toolName, args] of cases) {
      const tool = TOOL_DEFS.find((candidate: { name: string }) => candidate.name === toolName)
      expect(tool?.schema.safeParse(args).success, `${toolName} accepted missing chat_id`).toBe(false)
      expect(tool?.schema.safeParse({ ...args, chat_id: '00000000-0000-4000-8000-000000000001' }).success, `${toolName} rejected explicit chat_id`).toBe(true)
    }
  })
  test('chat_id schema rejects empty and whitespace values for every chat tool', () => {
    const cases = [
      ['message_send', { text: 'x' }],
      ['message_send', { text: 'x', reply_to_message_id: 'msg:m1' }],
      ['message_history', {}],
      ['message_search', { query: 'x' }],
    ] as const
    for (const [toolName, args] of cases) {
      const tool = TOOL_DEFS.find((candidate: { name: string }) => candidate.name === toolName)
      expect(tool, `${toolName} schema is available`).toBeTruthy()
      for (const chatId of ['', '   ', '\t']) {
        expect(
          tool?.schema.safeParse({ ...args, chat_id: chatId }).success,
          `${toolName} schema accepted chat_id=${JSON.stringify(chatId)}`,
        ).toBe(false)
      }
      for (const chatId of ['00000000-0000-4000-8000-000000000001', '211983']) {
        expect(
          tool?.schema.safeParse({ ...args, chat_id: chatId }).success,
          `${toolName} schema rejected chat_id=${chatId}`,
        ).toBe(true)
      }
    }
  })
  test('chat actions reject empty and whitespace chat_id through MCP before backend effects', async () => {
    const h = harness(['alice'])
    const restGet = vi.fn(h.deps.restGet)
    h.deps.restGet = restGet
    const client = await connect(h.deps)
    const cases = [
      ['message_send', { text: 'x' }],
      ['message_send', { text: 'x', reply_to_message_id: 'msg:m1' }],
      ['message_history', {}],
      ['message_search', { query: 'x' }],
    ] as const
    for (const chatId of ['', '   ', '\t']) {
      for (const [toolName, args] of cases) {
        const result = await client.callTool({ name: toolName, arguments: { ...args, chat_id: chatId } })
        expect(result.isError, `${toolName} accepted chat_id=${JSON.stringify(chatId)}`).toBe(true)
      }
    }
    expect(restGet).not.toHaveBeenCalled()
    expect(h.calls.inserts).toHaveLength(0)
    expect(h.calls.rpcs).toHaveLength(0)
    await client.close()
  })
  test('missing chat diagnostics only name real resolution inputs', async () => {
    const modulePath = fileURLToPath(new URL('../../../../apps/desktop/electron/mcp/gugu-im-server.mjs', import.meta.url))
    function environmentVariableContract(sourceText: string) {
      const source = ts.createSourceFile(modulePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
      const readEnvironmentVariables = new Set<string>()
      const mentionedEnvironmentVariables = new Set<string>()
      const isWriteOnlyTarget = (node: ts.Node): boolean => {
        let current = node
        while (current.parent) {
          const parent = current.parent
          if (
            ts.isBinaryExpression(parent)
            && parent.left === current
            && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
          ) return true
          if (ts.isDeleteExpression(parent) && parent.expression === current) return true
          if (
            (ts.isParenthesizedExpression(parent) && parent.expression === current)
            || (ts.isArrayLiteralExpression(parent) && parent.elements.includes(current as ts.Expression))
            || (ts.isObjectLiteralExpression(parent) && parent.properties.includes(current as ts.ObjectLiteralElementLike))
            || (ts.isPropertyAssignment(parent) && parent.initializer === current)
            || (ts.isSpreadElement(parent) && parent.expression === current)
            || (ts.isSpreadAssignment(parent) && parent.expression === current)
          ) {
            current = parent
            continue
          }
          return false
        }
        return false
      }
      const visit = (node: ts.Node): void => {
        const environmentVariable = (
          ts.isPropertyAccessExpression(node)
          && ts.isPropertyAccessExpression(node.expression)
          && ts.isIdentifier(node.expression.expression)
          && node.expression.expression.text === 'process'
          && node.expression.name.text === 'env'
        ) ? node.name.text : (
          ts.isElementAccessExpression(node)
          && ts.isPropertyAccessExpression(node.expression)
          && ts.isIdentifier(node.expression.expression)
          && node.expression.expression.text === 'process'
          && node.expression.name.text === 'env'
          && ts.isStringLiteral(node.argumentExpression)
        ) ? node.argumentExpression.text : null
        if (environmentVariable && !isWriteOnlyTarget(node)) readEnvironmentVariables.add(environmentVariable)
        if (
          ts.isNewExpression(node)
          && ts.isIdentifier(node.expression)
          && node.expression.text === 'Error'
        ) {
          for (const argument of node.arguments ?? []) {
            for (const match of argument.getText(source).matchAll(/\bGUGU_[A-Z0-9_]+\b/g)) {
              mentionedEnvironmentVariables.add(match[0])
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
      return { mentionedEnvironmentVariables, readEnvironmentVariables }
    }
    const actual = environmentVariableContract(readFileSync(modulePath, 'utf8'))
    expect([...actual.mentionedEnvironmentVariables].sort()).toEqual(
      [...actual.mentionedEnvironmentVariables].filter((name) => actual.readEnvironmentVariables.has(name)).sort(),
    )
    const writeOnly = environmentVariableContract(
      `
        process.env.GUGU_WRITE_ONLY = 'x'
        ;[process.env.GUGU_ARRAY_WRITE] = ['x']
        ;({ value: process.env.GUGU_OBJECT_WRITE } = { value: 'x' })
        delete process.env.GUGU_DELETED
        throw new Error('set GUGU_WRITE_ONLY, GUGU_ARRAY_WRITE, GUGU_OBJECT_WRITE, or GUGU_DELETED')
      `,
    )
    expect([...writeOnly.readEnvironmentVariables]).toEqual([])
    expect([...writeOnly.mentionedEnvironmentVariables].sort()).toEqual([
      'GUGU_ARRAY_WRITE',
      'GUGU_DELETED',
      'GUGU_OBJECT_WRITE',
      'GUGU_WRITE_ONLY',
    ])
    const realRead = environmentVariableContract(
      `process.env.GUGU_READ_WRITE += 'x'; const value = process.env.GUGU_READ; throw new Error('set GUGU_READ or GUGU_READ_WRITE')`,
    )
    expect([...realRead.readEnvironmentVariables].sort()).toEqual(['GUGU_READ', 'GUGU_READ_WRITE'])
    const contextWithoutChat = TEST_CONTEXT
    const injected = {
      restGet: vi.fn(async () => []),
      restRpc: vi.fn(async (name: string) => (name === 'chat_facts' ? [{ kind: 'group' }] : [])),
    }
    await expect(callToolImpl(contextWithoutChat, 'message_members', {}, injected))
      .rejects.toThrow('chat_id is required; the gugu MCP server never infers a conversation target')
    expect(injected.restGet).not.toHaveBeenCalled()
  })
})
describe('gugu 原子工具 MCP server（#1060 SDK 迁移 → #4191 原子化）', () => {
  test('grant abort reaches an in-flight backend fetch', async () => {
    const grant = new AbortController()
    let started!: () => void
    const fetchStarted = new Promise<void>((resolve) => { started = resolve })
    let fetchSignal: AbortSignal | undefined
    const client = await connect({
      signal: grant.signal,
      fetch: async (_input: unknown, init?: RequestInit) => {
        fetchSignal = init?.signal ?? undefined
        started()
        return new Promise<Response>((_, reject) => fetchSignal?.addEventListener(
          'abort', () => reject(fetchSignal?.reason), { once: true },
        ))
      },
    })
    const calling = client.callTool({ name: 'profile_whoami', arguments: {} })
    await fetchStarted
    grant.abort()
    const result = await calling
    expect(fetchSignal?.aborted).toBe(true)
    expect(result.isError).toBe(true)
    await client.close()
  })
  test('#4562 calling the retired message_send_local is an unknown-tool error, loudly', async () => {
    const client = await connect(harness().deps)
    const callText = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const outcome = await client
        .callTool({ name, arguments: args })
        .then((result) => ({ kind: 'result' as const, result }), (error) => ({ kind: 'error' as const, error }))
      if (outcome.kind === 'error') {
        return outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
      }
      expect((outcome.result as { isError?: boolean }).isError, `${name} 应当失败`).toBe(true)
      return text(outcome.result)
    }
    const retired = await callText('message_send_local', { to_user_ids: ['user:x'], text: 'hi' })
    console.log('[#4562] retired-tool verbatim error:', retired)
    expect(retired).toMatch(/not found|unknown tool/i)
    expect(retired).toContain('message_send_local')
    const retiredBadArgs = await callText('message_send_local', { nonsense: 42 })
    console.log('[#4562] retired-tool with bad args:', retiredBadArgs)
    expect(retiredBadArgs).toMatch(/not found|unknown tool/i)
    expect(retiredBadArgs).toContain('message_send_local')
    // message_reply 并入 message_send(回复 = 带 reply_to_message_id 的一次发送):旧名同样是响亮的未知工具。
    const retiredReply = await callText('message_reply', { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', reply_to_message_id: 'msg:m1' })
    expect(retiredReply).toMatch(/not found|unknown tool/i)
    expect(retiredReply).toContain('message_reply')
    const liveBadArgs = await callText('message_send', { nonsense: 42 })
    console.log('[#4562] live-tool with bad args:', liveBadArgs)
    expect(liveBadArgs).not.toMatch(/not found|unknown tool/i)
    await client.close()
  })
  test('tools/list advertises the IM tools, one group webhook tool and one group bot tool', async () => {
    const client = await connect(harness().deps)
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'activity_chat_list', 'contact_friend', 'download_file', 'expert_get', 'expert_list', 'expert_save', 'expert_use', 'file_put', 'generate_image', 'generate_video', 'group_add_agent', 'group_announcement_delete', 'group_announcement_post', 'group_announcement_update', 'group_avatar_set', 'group_bot', 'group_create', 'group_info', 'group_join_decide', 'group_join_requests', 'group_leave', 'group_list', 'group_remove_member', 'group_set_role', 'group_update', 'group_webhook', 'message_conversations', 'message_history', 'message_invitations', 'message_invite', 'message_members',
      'message_rules', 'message_search', 'message_send', 'message_send_as_owner',
      'owner_friends_list', 'profile_lookup', 'profile_update', 'profile_whoami', 'session_peers', 'sticker_catalog', 'sticker_manage', 'sticker_save',
      'topic_delete', 'topic_invite', 'topic_list', 'topic_members', 'topic_open', 'transcribe_audio',
    ])
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe('object')
      expect(tool.inputSchema.oneOf, tool.name).toBeUndefined()
      expect(tool.inputSchema.anyOf, tool.name).toBeUndefined()
      const action = (tool.inputSchema.properties as Record<string, unknown> | undefined)?.action
      if (tool.name === 'group_webhook') {
        expect(action).toMatchObject({ enum: ['list', 'create', 'update', 'address', 'rotate', 'disable', 'delete'] })
        expect(tool.inputSchema.required).toEqual(['action'])
      } else if (tool.name === 'group_bot') {
        expect(action).toMatchObject({ enum: ['list', 'create', 'rotate', 'disable', 'enable', 'delete'] })
        expect(tool.inputSchema.required).toEqual(['action'])
      } else expect(action, tool.name).toBeUndefined()
    }
    const contactFriend = TOOL_DEFS.find((def: { name: string }) => def.name === 'contact_friend')
    expect(contactFriend?.schema?.shape?.chat_id, 'contact_friend resolves its chat through the social-group RPC').toBeUndefined()
    const sendDescription = tools.find((tool) => tool.name === 'message_send')?.description ?? ''
    expect(sendDescription).toContain('reply_to_message_id')
    expect(sendDescription).not.toContain('message_reply')
    expect(sendDescription).toContain('session_message')
    expect(sendDescription).not.toContain('message_send_local')
    // One send for text and files (MCP surface review 11-16): its file field says it shows a chat-folder file by reference.
    const sendSchema = tools.find((tool) => tool.name === 'message_send')?.inputSchema as { properties: Record<string, { description?: string }> }
    expect(sendSchema.properties.file.description).toContain('A folder file (gugu-file://<id>) to send')
    expect(sendSchema.properties.file_path).toBeDefined()
    // A file from this computer: file_put's own arguments, with the same meaning, folder's default too.
    const putSchema = tools.find((tool) => tool.name === 'file_put')?.inputSchema as { properties: Record<string, { description?: string }> }
    for (const key of ['file_path', 'file_name', 'mime_type', 'folder', 'read_only', 'temporary', 'file', 'stamp']) expect(sendSchema.properties[key], key).toBeDefined()
    for (const key of ['file_name', 'mime_type', 'temporary', 'stamp']) expect(sendSchema.properties[key]!.description, key).toBe(putSchema.properties[key]!.description)
    expect(sendSchema.properties.folder!.description).toContain('Left out: 附件, the attachments folder.')
    expect(putSchema.properties.folder!.description).toBe(sendSchema.properties.folder!.description)
    await client.close()
  })
  test('session_peers groups UUID and display aliases under one identity in registry order', async () => {
    const model = { source: 'harness', id: 'gpt-6.2-sol', spawn_model_id: 'gpt-6.2-sol' }
    const hostPeers = [
      { identity: { users: { id: '11111111-1111-4111-8111-111111111111', gugu_number: 1001, display_name: 'Codex 1' } }, sessionId: 'conversation-a', title: 'Review delivery routing', model },
      { identity: { users: { id: '22222222-2222-4222-8222-222222222222', gugu_number: 1002, display_name: 'Claude 1' } }, sessionId: 'conversation-b', title: 'Update docs' },
    ]
    const memberIds = hostPeers.map((row) => row.identity.users.id)
    const h = harness(memberIds)
    const restGet = h.deps.restGet
    h.deps.restGet = async (path: string) => path.startsWith('users?id=in')
      ? hostPeers.map((row) => row.identity.users)
      : restGet(path)
    const client = await connect({ ...h.deps, callSessionHost: async () => hostPeers })
    const rows = JSON.parse(text(await client.callTool({ name: 'session_peers', arguments: {} }))).items as Array<Record<string, unknown>>
    // MCP surface review 11-16: flat rows whose addresses are written ready to pass.
    expect(rows.map((row) => row.aid)).toEqual(memberIds.map((id) => `aid:${id}`))
    const members = JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } }))).items as Array<{ user_id: string }>
    // 同一批身份、同一种 user: 写法;顺序各按各的(名录按最近活动,成员按名字)。
    expect(rows.map((row) => String(row.aid).replace(/^aid:/, 'user:')).sort()).toEqual(members.map((member) => member.user_id).sort())
    expect(rows[0]).toMatchObject({ name: 'Codex 1', title: 'Review delivery routing', session: 'session:conversation-a', gugu: 'gugu:1001' })
    expect(rows[0].model).toEqual(model)
    expect(rows[0].identity).toBeUndefined()
    expect(rows[0].sessionId).toBeUndefined()
    expect(rows[0].user_id).toBeUndefined()
    await client.close()
  })
  // #5947 名录是全机的,调用者自己那一行也在里面 —— 与 message_members 同一判据标出来,别把读者当第三方呈现给他自己。
  test('session_peers marks the caller\'s own row with is_self — the same criterion message_members uses', async () => {
    const SELF = '44444444-4444-4444-8444-444444444444'
    const OTHER = '55555555-5555-4555-8555-555555555555'
    const hostPeers = [
      { identity: { users: { id: OTHER, gugu_number: null, display_name: 'Codex 6' } }, sessionId: 'conversation-other', title: 'Codex 6' },
      { identity: { users: { id: SELF, gugu_number: null, display_name: 'Codex 7' } }, sessionId: 'conversation-self', title: 'Codex 7' },
    ]
    const peersAs = async (context: Record<string, unknown>, host: unknown = hostPeers) => {
      const rows = JSON.parse(await callToolImpl({ ...TEST_CONTEXT, ...context, runHostAction: async () => host }, 'session_peers', {})).items as Array<{ aid: string; is_self?: unknown }>
      return rows.map((row) => [row.aid, row.is_self])
    }
    expect(await peersAs({ agentId: SELF })).toEqual([[`aid:${OTHER}`, false], [`aid:${SELF}`, true]])
    // 对照:调用者不在名录里 ⇒ 每一行都明确是 false,不是缺键
    expect(await peersAs({ agentId: '66666666-6666-4666-8666-666666666666' })).toEqual([[`aid:${OTHER}`, false], [`aid:${SELF}`, false]])
    // 宿主回了不是名录的东西 ⇒ 具名报错,不是一个裸 TypeError
    await expect(peersAs({ agentId: SELF }, { peers: hostPeers })).rejects.toThrow(/non-directory result/)
  })
  // spec im-mcp 列表约定:一台机器上可能有上百条会话,名录按窗口给、能按名字 / 状态 / 置顶筛。
  test('session_peers windows the host directory and filters by name, status and pinned', async () => {
    const peer = (n: number, extra: Record<string, unknown>) => ({
      identity: { users: { id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, gugu_number: null, display_name: `Codex ${n}` } },
      sessionId: `conversation-${n}`,
      title: `Session ${n}`,
      status: 'idle',
      detail: 'done',
      pinned: false,
      last_active_at: null,
      ...extra,
    })
    const host = [
      ...Array.from({ length: 45 }, (_, i) => peer(i + 1, {})),
      peer(46, { title: 'Deploy dashboard', status: 'needs_user', detail: 'approval' }),
      peer(47, { title: 'Dashboard copy', pinned: true }),
    ]
    const peers = async (args: Record<string, unknown>) =>
      JSON.parse(await callToolImpl({ ...TEST_CONTEXT, runHostAction: async () => host }, 'session_peers', args)) as {
        total: number; rows: string | null; next: string | null; items: Array<{ title: string }>
      }
    const first = await peers({})
    expect(first).toMatchObject({ total: 47, rows: '1-20', next: '21-40' })
    expect((await peers({ rows: '41-60' })).items.map((row) => row.title))
      .toEqual(['Session 41', 'Session 42', 'Session 43', 'Session 44', 'Session 45', 'Deploy dashboard', 'Dashboard copy'])
    expect((await peers({ name: 'dashboard' })).items.map((row) => row.title))
      .toEqual(['Deploy dashboard', 'Dashboard copy'])
    expect((await peers({ status: 'approval' })).items.map((row) => row.title)).toEqual(['Deploy dashboard'])
    expect((await peers({ status: 'needs_user' })).total).toBe(1)
    expect((await peers({ pinned: true })).items.map((row) => row.title)).toEqual(['Dashboard copy'])
    // name 也匹配联系人名(display_name)
    expect((await peers({ name: 'codex 12' })).items.map((row) => row.title)).toEqual(['Session 12'])
  })
  const CHILD_USER_ID = '33333333-3333-4333-8333-333333333333'
  const childPeer = {
    identity: { users: { id: CHILD_USER_ID, gugu_number: 1003, display_name: '观甲一' } },
    sessionId: 'child-conversation',
  }
  function peersHarness() {
    const h = harness(['agent-1', CHILD_USER_ID])
    const restGet = h.deps.restGet
    h.deps.restGet = async (path: string) => path.startsWith('users?id=in')
      ? [childPeer.identity.users]
      : restGet(path)
    return h
  }
  test('message_send resolves a session: recipient and stores the bare identity UUID', async () => {
    const h = peersHarness()
    const client = await connect({ ...h.deps, callSessionHost: async () => [childPeer] })
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: ['session:child-conversation'] },
    })
    expect(text(result)).toMatch(/^sent/)
    expect(h.calls.inserts).toHaveLength(1)
    const row = h.calls.inserts[0][1] as Record<string, unknown>
    for (const stored of row.to_user_ids as string[]) {
      expect(stored, 'stored recipient must be a bare identity UUID, never a typed address').toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      )
    }
    expect(row.to_user_ids).toEqual([CHILD_USER_ID])
    await client.close()
  })
  test('message_send still stores a bare UUID for the user: form, and both forms reach the same row', async () => {
    const h = peersHarness()
    const client = await connect({ ...h.deps, callSessionHost: async () => [childPeer] })
    await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: [`user:${CHILD_USER_ID}`] },
    })
    expect((h.calls.inserts[0][1] as Record<string, unknown>).to_user_ids).toEqual([CHILD_USER_ID])
    await client.close()
  })
  // Owner 2026-11-27: an address written as its first 8+ characters is matched as every short id is (idPrefix.ts).
  test.each(['user:33333333', 'aid:33333333-33'])('message_send resolves %s among the chat\'s members', async (address) => {
    const h = peersHarness()
    const client = await connect({ ...h.deps, callSessionHost: async () => [childPeer] })
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: [address] },
    })
    expect(text(result)).toMatch(/^sent/)
    expect((h.calls.inserts[0][1] as Record<string, unknown>).to_user_ids).toEqual([CHILD_USER_ID])
    await client.close()
  })
  // @all is "*" in to_user_ids, as the composer's @all writes it; the text says it, and a text @all without it is refused.
  test('message_send addresses everyone with "*" and writes @all; a text @all without "*" is refused', async () => {
    const h = peersHarness()
    const client = await connect({ ...h.deps, callSessionHost: async () => [childPeer] })
    const sent = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '开会了', to_user_ids: ['*'] } })
    expect(text(sent)).toMatch(/^sent/)
    const row = h.calls.inserts[0][1] as Record<string, unknown>
    expect(row.to_user_ids).toEqual(['*'])
    expect(row.content).toBe('@all 开会了')
    const refused = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '@all 开会了', to_user_ids: [] } })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('@all ("*")')
    expect(h.calls.inserts).toHaveLength(1)
    await client.close()
  })
  test('message_send says which chat a short address matched no member of, and sends nothing', async () => {
    const h = peersHarness()
    const client = await connect({ ...h.deps, callSessionHost: async () => [childPeer] })
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: ['user:44444444'] },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toMatch(/no member of chat 00000000-0000-4000-8000-000000000001 matches user:44444444/)
    expect(h.calls.inserts).toHaveLength(0)
    await client.close()
  })
  // A short user: id is resolved among the members of the chat the send goes to, whatever names that chat: the owner's
  // address names the private chat with them, and a prefix there must not reach the database as written.
  test('message_send to the owner address resolves a short user: recipient in that private chat, and refuses one matching no member', async () => {
    const OWNER = '55555555-5555-4555-8555-555555555555'
    const ownerToken = `x.${Buffer.from(JSON.stringify({ sub: OWNER })).toString('base64url')}.x`
    const dm = '00000000-0000-4000-8000-0000000000d1'
    const h = harness(['agent-1', OWNER])
    const baseRestRpc = h.deps.restRpc as (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>
    let opened = 0
    const restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'open_dm') { opened += 1; return dm }
      return baseRestRpc(name, body, profile)
    }
    const server = createGuguImServerImpl(() => ({ ...TEST_CONTEXT, getAccessToken: async () => ownerToken }),
      { trackRequest: passThrough, ...h.deps, restRpc })
    const [ct, st] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await Promise.all([server.connect(st), client.connect(ct)])
    try {
      const whole = await client.callTool({
        name: 'message_send', arguments: { chat_id: `user:${OWNER}`, text: '收到', to_user_ids: [`user:${OWNER}`] },
      })
      expect(text(whole)).toMatch(/^sent/)
      const openedForWhole = opened
      const sent = await client.callTool({
        name: 'message_send', arguments: { chat_id: `user:${OWNER}`, text: '收到', to_user_ids: [`user:${OWNER.slice(0, 8)}`] },
      })
      expect(text(sent)).toMatch(/^sent/)
      expect((h.calls.inserts[1][1] as Record<string, unknown>).to_user_ids).toEqual([OWNER])
      // Matching the prefix opens nothing the whole id would not.
      expect(opened - openedForWhole).toBe(openedForWhole)
      const short = await client.callTool({
        name: 'message_send', arguments: { chat_id: `user:${OWNER}`, text: '收到', to_user_ids: ['user:18fc30b8'] },
      })
      expect(short.isError).toBe(true)
      expect(text(short)).toMatch(/no member of chat user:55555555-5555-4555-8555-555555555555 matches user:18fc30b8/)
      expect(h.calls.inserts).toHaveLength(2)
      expect(opened).toBe(2 * openedForWhole)
    } finally {
      await client.close()
    }
  })
  test('a short owner recipient in a terminal session gets the terminal refusal and opens no private chat', async () => {
    const OWNER = '55555555-5555-4555-8555-555555555555'
    const ownerToken = `x.${Buffer.from(JSON.stringify({ sub: OWNER })).toString('base64url')}.x`
    const h = harness(['agent-1', OWNER])
    const baseRestRpc = h.deps.restRpc as (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>
    let opened = 0
    const restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'open_dm') { opened += 1; return '00000000-0000-4000-8000-0000000000d1' }
      return baseRestRpc(name, body, profile)
    }
    const server = createGuguImServerImpl(() => ({ ...TEST_CONTEXT, ownerReads: 'terminal', getAccessToken: async () => ownerToken }),
      { trackRequest: passThrough, ...h.deps, restRpc })
    const [ct, st] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await Promise.all([server.connect(st), client.connect(ct)])
    try {
      const result = await client.callTool({
        name: 'message_send', arguments: { chat_id: `user:${OWNER}`, text: '收到', to_user_ids: [`user:${OWNER.slice(0, 8)}`] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/your owner reads this terminal session/)
      expect(opened).toBe(0)
      expect(h.calls.inserts).toHaveLength(0)
    } finally {
      await client.close()
    }
  })
  test('message_send fails loud when a session: recipient is not addressable on this machine', async () => {
    const h = peersHarness()
    const client = await connect({ ...h.deps, callSessionHost: async () => [] })
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: ['session:child-conversation'] },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toMatch(/not an addressable session on this machine/)
    expect(h.calls.inserts).toHaveLength(0)
    await client.close()
  })
  describe('#4566 to_user_ids 解析边界', () => {
    const hostWith = (rows: unknown) => ({ context: { runHostAction: async () => rows } })
    test('session: resolves to the bare identity UUID', async () => {
      await expect(resolveRecipientAddresses(['session:child-conversation'], hostWith([childPeer])))
        .resolves.toEqual([CHILD_USER_ID])
    })
    test('session: written as a prefix resolves among the addressable sessions; several are refused with the candidates', async () => {
      await expect(resolveRecipientAddresses(['session:child-co'], hostWith([childPeer]))).resolves.toEqual([CHILD_USER_ID])
      const twin = { ...childPeer, sessionId: 'child-copy' }
      await expect(resolveRecipientAddresses(['session:child-co'], hostWith([childPeer, twin])))
        .rejects.toThrow(/session:child-co matches 2 sessions: session:child-conversation, session:child-copy/)
    })
    test('a non-UUID identity from the host fails loud instead of reaching the column', async () => {
      const typedFromHost = [{ ...childPeer, identity: { users: { ...childPeer.identity.users, id: `user:${CHILD_USER_ID}` } } }]
      await expect(resolveRecipientAddresses(['session:child-conversation'], hostWith(typedFromHost)))
        .rejects.toThrow(/non-UUID identity/)
    })
    test('user: entries and an empty list are handed through without asking the host', async () => {
      let asked = 0
      const counting = { context: { runHostAction: async () => { asked += 1; return [childPeer] } } }
      await expect(resolveRecipientAddresses([CHILD_USER_ID], counting)).resolves.toEqual([CHILD_USER_ID])
      await expect(resolveRecipientAddresses(null, counting)).resolves.toBeNull()
      expect(asked).toBe(0)
    })
  })
  test('message_send rejects a bare id in to_user_ids, as before', async () => {
    const h = peersHarness()
    const client = await connect({ ...h.deps, callSessionHost: async () => [childPeer] })
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: [CHILD_USER_ID] },
    })
    expect(result.isError).toBe(true)
    expect(h.calls.inserts).toHaveLength(0)
    await client.close()
  })
  describe('#5048 gugu:<号> 短址', () => {
    function numberHarness() {
      const h = peersHarness()
      const rpcs: Array<[string, Record<string, unknown>]> = []
      const deps = {
        ...h.deps,
        restRpc: async (name: string, body: Record<string, unknown>, profile?: string) => {
          rpcs.push([name, body])
          if (name === 'search_users' && body.p_query === '1003') {
            return [
              { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', display_name: '1003 号房', type: 'human', gugu_number: 91003 },
              { id: CHILD_USER_ID, display_name: '观甲一', type: 'agent', gugu_number: 1003 },
            ]
          }
          // ❌ 不许在这里 return [] 兜底:chat_facts / list_member_ids 也走 restRpc,
          // 一刀切回空等于「这条 chat 不存在、一个成员都没有」,整组用例会以「收件人不在成员里」失败。
          return h.deps.restRpc(name, body, profile)
        },
      }
      return { ...h, deps, rpcs }
    }
    test('message_send resolves gugu:<号> through search_users and stores the bare UUID', async () => {
      const h = numberHarness()
      const client = await connect(h.deps)
      const result = await client.callTool({
        name: 'message_send',
        arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: ['gugu:1003'] },
      })
      expect(text(result)).toMatch(/^sent/)
      expect(h.rpcs.filter(([name]) => name === 'search_users')).toEqual([['search_users', { p_query: '1003' }]])
      expect(h.calls.inserts).toHaveLength(1)
      const row = h.calls.inserts[0][1] as Record<string, unknown>
      expect(row.to_user_ids).toEqual([CHILD_USER_ID])
      await client.close()
    })
    test('an unknown 咕咕号 fails loud before any insert, naming the number', async () => {
      const h = numberHarness()
      const client = await connect(h.deps)
      const result = await client.callTool({
        name: 'message_send',
        arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: ['gugu:4242'] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/no person or agent of your owner with Gugu number 4242/)
      expect(h.calls.inserts).toHaveLength(0)
      await client.close()
    })
    test('a bare number is rejected by name, pointing at gugu:<number>', async () => {
      const h = numberHarness()
      const client = await connect(h.deps)
      const result = await client.callTool({
        name: 'message_send',
        arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '行动开始', to_user_ids: ['1003'] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/to_user_ids\[0\].*bare value "1003".*gugu:<number>/)
      expect(h.rpcs.filter(([name]) => name === 'search_users')).toHaveLength(0)
      expect(h.calls.inserts).toHaveLength(0)
      await client.close()
    })
    test('the owner\'s own 咕咕号 resolves through the caller\'s own identity row when search_users hides self', async () => {
      const OWNER = '55555555-5555-4555-8555-555555555555'
      const ownerToken = `x.${Buffer.from(JSON.stringify({ sub: OWNER })).toString('base64url')}.x`
      const h = harness(['agent-1', OWNER, 'alice'])
      const gets: string[] = []
      const origGet = h.deps.restGet
      const injected = {
        ...h.deps,
        // search_users 故意回空(这条用例测的就是「查不到自己」时的兜底);
        // 其余 RPC(chat_facts / list_member_ids)必须落回基座桩,❌ 不能一刀切回空。
        restRpc: async (name: string, body: Record<string, unknown>, profile?: string) => (
          name === 'search_users' ? [] : h.deps.restRpc(name, body, profile)
        ),
        restGet: async (path: string) => {
          gets.push(path)
          if (path.startsWith(`users?id=eq.${OWNER}&gugu_number=eq.7&`)) {
            return [{ id: OWNER, display_name: '老板', type: 'human', gugu_number: 7 }]
          }
          if (path.startsWith('users?id=eq.')) return []
          return origGet(path)
        },
      }
      const server = createGuguImServerImpl(() => ({ ...TEST_CONTEXT, getAccessToken: async () => ownerToken }), { trackRequest: passThrough, ...injected })
      const [ct, st] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'test', version: '1.0.0' })
      await Promise.all([server.connect(st), client.connect(ct)])
      const sent = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '收到', to_user_ids: ['gugu:7'] } })
      expect(text(sent)).toMatch(/^sent/)
      expect((h.calls.inserts[0][1] as Record<string, unknown>).to_user_ids).toEqual([OWNER])
      expect(gets.filter((path) => path.includes('gugu_number=eq.7'))).toEqual([
        `users?id=eq.${OWNER}&gugu_number=eq.7&select=id,display_name,type,gugu_number`,
      ])
      const miss = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '收到', to_user_ids: ['gugu:8'] } })
      expect(miss.isError).toBe(true)
      expect(text(miss)).toMatch(/Gugu number 8/)
      expect(h.calls.inserts).toHaveLength(1)
      await client.close()
    })
    test('profile_lookup takes the typed address too', async () => {
      const h = numberHarness()
      const out = await callTool('profile_lookup', { gugu_number: 'gugu:1003' }, { restRpc: h.deps.restRpc, restGet: async () => [] })
      expect(JSON.parse(String(out))).toMatchObject({ user_id: `user:${CHILD_USER_ID}`, gugu_number: 1003, display_name: '观甲一' })
      const client = await connect(h.deps)
      const viaSchema = await client.callTool({ name: 'profile_lookup', arguments: { gugu_number: 'gugu:1003' } })
      expect(JSON.parse(text(viaSchema))).toMatchObject({ user_id: `user:${CHILD_USER_ID}` })
      await client.close()
    })
    test('profile_lookup accepts the canonical user address', async () => {
      const h = numberHarness()
      const out = await callTool(
        'profile_lookup',
        { gugu_number: `user:${CHILD_USER_ID}` },
        {
          restRpc: h.deps.restRpc,
          restGet: async (path: string) => path.startsWith(`users?id=eq.${CHILD_USER_ID}`)
            ? [{ id: CHILD_USER_ID, display_name: '观甲一', type: 'agent', gugu_number: 1003 }]
            : [],
        },
      )
      expect(JSON.parse(String(out))).toMatchObject({ user_id: `user:${CHILD_USER_ID}`, gugu_number: 1003 })
    })
    test('profile_lookup rejects an unknown canonical user address loudly', async () => {
      const h = numberHarness()
      await expect(callTool(
        'profile_lookup',
        { gugu_number: `user:${CHILD_USER_ID}` },
        { restRpc: h.deps.restRpc, restGet: async () => [] },
      )).rejects.toThrow(`no person or agent with user address user:${CHILD_USER_ID} is visible to you`)
    })
  })
  test('session_peers fails loud when host identity resolution is ambiguous', async () => {
    const client = await connect({ ...harness().deps, callSessionHost: async () => { throw new Error('local peers identity lookup: ambiguous identity.users.id') } })
    const result = await client.callTool({ name: 'session_peers', arguments: {} })
    expect(result.isError).toBe(true)
    expect(text(result)).toMatch(/ambiguous identity\.users\.id/)
    await client.close()
  })
  test('schema 校验：message_send 缺 text / 未知工具名 → 拒绝', async () => {
    const client = await connect(harness(['alice']).deps)
    const reject = async (name: string, args: Record<string, unknown>) => {
      try { return (await client.callTool({ name, arguments: args })).isError === true } catch { return true }
    }
    expect(await reject('message_send', { chat_id: '00000000-0000-4000-8000-000000000001' })).toBe(true) // 缺 text
    expect(await reject('message_nope', { chat_id: '00000000-0000-4000-8000-000000000001' })).toBe(true) // 原子化后没有 action 可猜:错名字整调用拒绝
    await client.close()
  })
  test('message_send rejects harness SendMessage shape with a corrective route', async () => {
    const client = await connect(harness(['alice']).deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: { to: 'researcher', message: 'hello' },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('harness SendMessage shape')
    expect(text(result)).toContain('session_message')
    await client.close()
  })
  test('message_send keeps missing-field errors actionable', async () => {
    const client = await connect(harness(['alice']).deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001' },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('text')
    await client.close()
  })
  test('message_send does not read or consume the agent inbox', async () => {
    const h = harness(['agent-1', 'alice'])
    const unreadRow = {
      id: 'm-unread', seq: 5, content: '收件箱里的触发消息', sender_user_id: 'owner-1',
      sender_display_name: '老板', sender_type: 'human', to_user_ids: ['agent-1'], is_whisper: false,
      reply_to_sender_user_id: null, listen_mode: 'active', chat_kind: 'dm', thread_root_id: null,
    }
    let pulls = 0
    // @@@5856 只截收件箱读(任何 pull_agent_* RPC);kind 与成员名单是发帖路径必经的**读**,交回底座桩
    // (❌ 不许在这里 return [] 兜底 —— 空名单是违约,会 fail-loud,测的就不是本意了)。
    const baseRestRpc = h.deps.restRpc as (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name.startsWith('pull_agent_')) {
        pulls += 1
        return [unreadRow]
      }
      return baseRestRpc(name, body, profile)
    }
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: '首次直接回帖' } })
    expect(result.isError).not.toBe(true)
    expect(h.calls.inserts).toHaveLength(1)
    expect(pulls).toBe(0)
    await client.close()
  })
  // An agent answers a group by the number its delivery envelope gives (`chat=`). The receipt links the chat the number
  // resolved to, so whoever draws the sent message builds message links from a chat id, never from the number.
  test('message_send by public number links the resolved chat in its receipt', async () => {
    const h = harness(['agent-1', 'alice'])
    const rpc = h.deps.restRpc
    h.deps.restRpc = async (name, body, profile) => name === 'chat_facts' && body.p_chat_id === '101'
      ? [{ id: '00000000-0000-4000-8000-000000000001', name: 'Group', kind: 'group', source_chat_id: null, group_prompt: null }]
      : rpc(name, body, profile)
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: { chat_id: '101', text: 'hi', to_user_ids: ['user:alice'] } })
    const sent = h.calls.inserts[0][1] as { id: string; chat_id: string }
    expect(sent.chat_id).toBe('00000000-0000-4000-8000-000000000001')
    expect(text(result)).toMatch(new RegExp(`^sent \\(id=msg:${sent.id}, link=gugu-chat://00000000-0000-4000-8000-000000000001/${sent.id}\\)`))
    await client.close()
  })
  test('message_send（成员合法）→ insert messages.text', async () => {
    const h = harness(['agent-1', 'alice'])
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: ['user:alice'] } })
    expect(text(r)).toMatch(/^sent/)
    expect(h.calls.inserts).toHaveLength(1)
    expect(h.calls.inserts[0][0]).toBe('messages')
    expect((h.calls.inserts[0][1] as Record<string, unknown>).content_type).toBe('text')
    await client.close()
  })
  test.each([
    [{ kind: 'offline', last_seen_at: '2026-11-26T23:49:55-08:00', host_label: 'Test device' }, 'Host "Test device" offline (last seen 2026-11-27 07:49 UTC).'],
    [{ kind: 'offline', last_seen_at: '2026-11-27T07:49:00Z' }, 'Host offline (last seen 2026-11-27 07:49 UTC).'],
    [{ kind: 'error', agent_user_id: 'alice', others: 1 }, 'user:alice: Agent reported an error (+1 other affected).'],
    [null, null],
  ])('uses the committed send receipt exactly once for %j', async (exception, note) => {
    const h = harness(['agent-1', 'alice'])
    const rpc = h.deps.restRpc
    const get = h.deps.restGet
    const reads: string[] = []
    h.deps.restRpc = async (name, body, profile) => {
      reads.push(name)
      if (name === 'agent_send_receipt') {
        expect(body).toEqual({ p_as: 'agent-1', p_message_id: (h.calls.inserts[0][1] as { id: string }).id })
        return { blocks: [], exception }
      }
      const result = await rpc(name, body, profile)
      return name === 'chat_facts' && Array.isArray(result) ? [{ ...result[0], agent_send_receipt: true }] : result
    }
    h.deps.restGet = async path => { reads.push(path.split('?')[0]); return get(path) }
    const actions: string[] = []
    const client = await connect({ ...h.deps, callSessionHost: async ({ action }: { action: string }) => { actions.push(action); return [] } })
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', to_user_ids: ['user:alice'], text: 'hello',
    } })
    const sent = h.calls.inserts[0][1] as { id: string; content: string }
    expect(text(result)).toBe(`sent (id=msg:${sent.id}, link=gugu-chat://00000000-0000-4000-8000-000000000001/${sent.id})${note ? `. ${note}` : ''}`)
    expect(reads.filter(name => ['agent_send_receipt', 'message_agent_delivery_blocks', 'get_agent_presence_batch'].includes(name))).toEqual(['agent_send_receipt'])
    expect(actions).not.toContain('devices')
    expect(actions).not.toContain('agent-status')
    expect(sent.content).toBe('hello')
    await client.close()
  })
  test.each([
    ['timeout', new Error('receipt timed out')],
    ['401', new RpcHttpError(401, { accessToken: 'expired' })],
  ])('a post-commit receipt %s keeps the text message ID without another insert', async (_, failure) => {
    const h = harness(['agent-1', 'alice'])
    const rpc = h.deps.restRpc
    const get = h.deps.restGet
    const order: string[] = []
    h.deps.restRpc = async (name, body, profile) => {
      if (name === 'agent_send_receipt') {
        order.push('receipt started')
        await Promise.resolve()
        order.push('receipt failed')
        throw failure
      }
      const result = await rpc(name, body, profile)
      return name === 'chat_facts' && Array.isArray(result) ? [{ ...result[0], agent_send_receipt: true }] : result
    }
    h.deps.restGet = async path => {
      if (path.startsWith('messages?chat_id=') && path.includes('created_at=gte.')) order.push('flood started')
      return get(path)
    }
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', to_user_ids: ['user:alice'], text: 'hello',
    } })
    expect(result.isError).not.toBe(true)
    expect(h.calls.inserts).toHaveLength(1)
    const { id } = h.calls.inserts[0][1] as { id: string }
    expect(text(result)).toBe(`sent (id=msg:${id}, link=gugu-chat://00000000-0000-4000-8000-000000000001/${id}); The message was sent, but recipient delivery could not be verified. Do not send it again.`)
    expect(order).toEqual(['receipt started', 'flood started', 'receipt failed'])
    await client.close()
  })

  test('a refused text insert keeps the write error and never reads a receipt', async () => {
    const h = harness(['agent-1', 'alice'])
    const insert = vi.fn(async () => { throw restWriteError('INSERT messages', 403, 'write rejected') })
    const rpc = vi.fn(h.deps.restRpc)
    const get = vi.fn(h.deps.restGet)
    const client = await connect({ ...h.deps, restInsert: insert, restRpc: rpc, restGet: get })
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', text: 'hello',
    } })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('INSERT messages → 403 write rejected')
    expect(insert).toHaveBeenCalledTimes(1)
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain('agent_send_receipt')
    expect(get.mock.calls.some(([path]) => path.startsWith('message_agent_delivery_blocks?'))).toBe(false)
    await client.close()
  })
  test('an older database receives only the original refusal read, even on the first send', async () => {
    const h = harness(['agent-1', 'alice'])
    const rpc = h.deps.restRpc
    const get = h.deps.restGet
    const reads: string[] = []
    h.deps.restRpc = async (name, body, profile) => { reads.push(name); return rpc(name, body, profile) }
    h.deps.restGet = async path => {
      reads.push(path.split('?')[0])
      return path.startsWith('message_agent_delivery_blocks?') ? [{ agent_user_id: 'alice', reason: 'agent_archived' }] : get(path)
    }
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', to_user_ids: ['user:alice'], text: 'hi',
    } })
    expect(text(result)).toContain('not delivered, recipient archived')
    expect(reads.filter(name => ['agent_send_receipt', 'message_agent_delivery_blocks', 'get_agent_presence_batch'].includes(name))).toEqual(['message_agent_delivery_blocks'])
    await client.close()
  })
  // 读不到的群由库拒(GCR01,chat.history_floor),那句原因和下一步原样给 agent;❌ 客户端不再按名单自己判「不是成员」。
  test('message_send to a group this agent cannot read posts nothing and passes on the database\'s reason', async () => {
    const h = harness(['alice'])
    const baseRestRpc = h.deps.restRpc as (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'list_member_ids') throw notReadable
      return baseRestRpc(name, body, profile)
    }
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', text: 'result', to_user_ids: ['user:alice'],
    } })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('You are not a member of "Group", so you cannot read its messages, topics or members. Ask an owner or admin of "Group" to add you.')
    expect(h.calls.inserts).toEqual([])
    await client.close()
  })
  test('message_send reports the persisted archived-recipient refusal while keeping the message in history', async () => {
    const h = harness(['agent-1', 'alice'])
    const get = h.deps.restGet
    h.deps.restGet = async (path: string) => path.startsWith('message_agent_delivery_blocks?')
      ? [{ agent_user_id: 'alice', reason: 'agent_archived' }] : get(path)
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', text: 'Archive marker', to_user_ids: ['user:alice'],
    } })
    expect(result.isError).not.toBe(true)
    expect(text(result)).toContain('not delivered, recipient archived')
    expect(text(result)).toContain('agent_archived')
    expect(text(result)).toContain('no replay after restoration')
    expect(h.calls.inserts).toHaveLength(1)
    await client.close()
  })
  test('#2383 message_send reports a removed-identity refusal apart from an archived one', async () => {
    const h = harness(['agent-1', 'alice', 'bob'])
    const get = h.deps.restGet
    h.deps.restGet = async (path: string) => path.startsWith('message_agent_delivery_blocks?')
      ? [{ agent_user_id: 'alice', reason: 'agent_archived' }, { agent_user_id: 'bob', reason: 'identity_removed' }] : get(path)
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', text: 'Removal marker', to_user_ids: ['user:alice', 'user:bob'],
    } })
    expect(result.isError).not.toBe(true)
    expect(text(result)).toContain('not delivered, recipient archived (user:alice; agent_archived')
    expect(text(result)).toContain('not delivered, recipient removed (user:bob; identity_removed; retained in history, the identity cannot be restored)')
    expect(h.calls.inserts).toHaveLength(1)
    await client.close()
  })
  test('#2383 message_send reports a refusal reason it does not know as not delivered, not as an error', async () => {
    const h = harness(['agent-1', 'alice'])
    const get = h.deps.restGet
    h.deps.restGet = async (path: string) => path.startsWith('message_agent_delivery_blocks?')
      ? [{ agent_user_id: 'alice', reason: 'a_reason_added_later' }] : get(path)
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', text: 'Later marker', to_user_ids: ['user:alice'],
    } })
    // 消息已经进了群:报错会让 agent 重发一遍。
    expect(result.isError).not.toBe(true)
    expect(text(result)).toContain('not delivered (user:alice; a_reason_added_later; retained in history')
    expect(h.calls.inserts).toHaveLength(1)
    await client.close()
  })
  // #2383 客户端不再预判收件人:库说了算。三种收件人 —— 正常成员、身份已移除的归档 agent(库收下、记 refusal)、
  // 从来不是成员的 id(库拒、工具说清是谁)—— 各走一遍真实的发送路径。
  test.each([
    { who: 'a current member', to: 'alice', refused: null, blocks: [], expect: /^sent \(id=/ },
    { who: 'a removed identity that once had a seat', to: 'bob', refused: null, blocks: [{ agent_user_id: 'bob', reason: 'identity_removed' }], expect: /not delivered, recipient removed \(user:bob; identity_removed/ },
    { who: 'an id that was never a member', to: 'ghost', refused: ['ghost'], blocks: [], expect: /Recipients are not members of chat 00000000-0000-4000-8000-000000000001: user:ghost\./ },
  ])('#2383 message_send to $who follows the server', async ({ to, refused, blocks, expect: expected }) => {
    const h = harness(['agent-1', 'alice'])
    const insert = h.deps.restInsert
    h.deps.restInsert = async (table: string, row: Record<string, unknown>) => { if (refused) throw recipientNotMember(refused); return insert(table, row) }
    const get = h.deps.restGet
    h.deps.restGet = async (path: string) => path.startsWith('message_agent_delivery_blocks?') ? blocks : get(path)
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: {
      chat_id: '00000000-0000-4000-8000-000000000001', text: 'ping', to_user_ids: [`user:${to}`],
    } })
    expect(result.isError === true).toBe(refused !== null)
    expect(text(result)).toMatch(expected)
    expect(h.calls.inserts).toHaveLength(refused ? 0 : 1)
    if (!refused) expect(h.calls.inserts[0][1]).toMatchObject({ to_user_ids: [to] })
    await client.close()
  })
  // @@@5856 读不到由库拒(GCR01);读得到的 chat 必有成员。名单回空/回 null 是违约:fail-loud 说出来,
  // ❌ 不许当空集(会把它说成「这些人不是成员」,与事实相反)、❌ 也不许当全集,更 ❌ 不许 .map 一个 null 崩成 TypeError。
  test.each([
    { name: 'restRpc 回 null(void/空 body)', rows: null },
    { name: '读到零行', rows: [] as unknown[] },
  ])('成员名单 $name 时 message_send fail-loud,而不是说「不是成员」', async ({ rows }) => {
    const h = harness(['alice'])
    const baseRestRpc = h.deps.restRpc as (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => (
      name === 'list_member_ids' ? rows : baseRestRpc(name, body, profile)
    )
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: ['user:alice'] } })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('list_member_ids answered chat 00000000-0000-4000-8000-000000000001 without members')
    expect(text(r)).not.toContain('不在本 chat')
    expect(h.calls.inserts).toHaveLength(0)
    await client.close()
  })
  // #84 主人与好友的私聊:agent 不在里面,库按 agent 读不到(chat_facts 无行、名单 GCR01)。MCP 按**主人本人**读它
  // 是不是私聊、成员是谁 —— ❌ 不靠库里「主人在就借给 agent」的旧可见域(gugu-supabase 20261220150000 收掉)。
  const ownerDm = '00000000-0000-4000-8000-0000000000d1'
  const ownerDmDeps = (h: ReturnType<typeof harness>, history: Array<Record<string, unknown>>) => ({
    ...h.deps,
    restRpc: async (name: string, body: Record<string, unknown>) => {
      const asAgent = body.p_as_user_id === 'agent-1'
      if (asAgent && (name === 'chat_facts' || name === 'list_member_ids')) {
        throw new RpcHttpError(400, { detail: `You are not in the conversation ${ownerDm}, so you cannot read it. — chat_not_readable` })
      }
      if (name === 'chat_facts') return [{ id: ownerDm, kind: 'dm', name: null }]
      if (name === 'list_member_ids') return [{ user_id: 'owner-1' }, { user_id: 'alice' }]
      if (name === 'message_history_as') { history.push(body); return [{ id: 'm1', seq: 1, content: 'hi from Alice' }] }
      return h.deps.restRpc(name, body)
    },
    restGet: async (path: string) => {
      if (path.startsWith('active_friendships?')) return [{ user_a_id: 'owner-1', user_b_id: 'alice', created_at: '2026-11-01T00:00:00Z' }]
      if (path.startsWith('users?id=eq.alice')) return [{ type: 'human' }]
      return h.deps.restGet(path)
    },
  })
  test('#84 message_history reads the owner\'s DM with a friend as the owner, since the agent cannot read it', async () => {
    const h = harness(['agent-1'])
    const history: Array<Record<string, unknown>> = []
    const rows = JSON.parse(await callTool('message_history', { chat_id: ownerDm }, ownerDmDeps(h, history)))
    expect(rows.map((row: { content: string }) => row.content)).toEqual(['hi from Alice'])
    expect(history).toEqual([expect.objectContaining({ p_chat_id: ownerDm, p_as_user_id: 'owner-1' })])
  })
  test('#84 message_send to the owner\'s DM with a friend points at message_send_as_owner and posts nothing', async () => {
    const h = harness(['agent-1'])
    await expect(callTool('message_send', { chat_id: ownerDm, text: 'hi' }, ownerDmDeps(h, [])))
      .rejects.toThrow(`message_send: chat ${ownerDm} is your owner's DM with a friend, and you are not in it. To write there as your owner (only when your owner asks), use message_send_as_owner with friend_user_id user:alice.`)
    expect(h.calls.inserts).toEqual([])
  })
  // 读不到的 chat,chat_facts 由库拒(GCR01);按 kind 把关的工具 ❌ 不许把它说成「不是话题/不是群」,message_rules ❌ 不许拿主人的令牌读出群规。
  test.each([
    ['topic_members', {}],
    ['topic_invite', { text: 'join us', to_user_ids: ['user:alice'] }],
    ['group_info', {}],
    ['message_rules', {}],
  ] as const)('%s on a chat this agent cannot read passes on the database\'s reason', async (tool, extra) => {
    const h = harness(['agent-1'])
    const reads: string[] = []
    const restRpc = async (name: string, body: Record<string, unknown>) => {
      if (name === 'chat_facts' || name === 'list_member_ids') throw notReadable
      return h.deps.restRpc(name, body)
    }
    const restGet = async (path: string) => { reads.push(path); return h.deps.restGet(path) }
    await expect(callTool(tool, { chat_id: '00000000-0000-4000-8000-000000000001', ...extra }, { ...h.deps, restRpc, restGet }))
      .rejects.toThrow('You are not a member of "Group", so you cannot read its messages, topics or members.')
    expect(reads.filter((path) => path.startsWith('chats?'))).toEqual([])
    expect(h.calls.inserts).toEqual([])
  })
  // An agent that names its own task by its session id gets told a session is not a chat, before any read.
  test('chat_id refuses a non-chat typed id and decodes a chat: id', async () => {
    const h = harness(['agent-1', 'alice'])
    const client = await connect(h.deps)
    const chat = '00000000-0000-4000-8000-000000000001'
    const refused = await client.callTool({ name: 'message_send', arguments: { chat_id: `session:${chat}`, text: 'hi', to_user_ids: ['user:alice'] } })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('a session is not a chat')
    expect(h.calls.inserts).toHaveLength(0)
    const sent = await client.callTool({ name: 'message_send', arguments: { chat_id: `chat:${chat}`, text: 'hi', to_user_ids: ['user:alice'] } })
    expect(text(sent)).toMatch(/^sent/)
    expect((h.calls.inserts[0][1] as Record<string, unknown>)).toMatchObject({ chat_id: chat })
    await client.close()
  })
  test('message_send cross-conversation send posts straight into the addressed chat', async () => {
    const h = harness(['alice'])
    const sourceRestGet = h.deps.restGet
    const sourceRestRpc = h.deps.restRpc
    h.deps.restGet = async (path: string) => {
      if (path.startsWith('users?id=in')) return [{ id: 'alice', display_name: 'Alice', type: 'human' }]
      return sourceRestGet(path)
    }
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'chat_facts' && body.p_chat_id === 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2') return [{ id: 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', kind: 'group', source_chat_id: null, group_prompt: null }]
      if (name === 'list_member_ids' && body.p_chat_id === 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2') {
        return [{ user_id: 'agent-1', role: 'member' }, { user_id: 'alice', role: 'member' }]
      }
      return sourceRestRpc(name, body, profile)
    }
    const client = await connect(h.deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', text: 'cross-chat', to_user_ids: ['user:alice'] },
    })
    expect(text(result)).toMatch(/^sent/)
    expect(writeRpcs(h.calls.rpcs)).toEqual([])
    expect(h.calls.inserts).toHaveLength(1)
    expect(h.calls.inserts[0][0]).toBe('messages')
    expect((h.calls.inserts[0][1] as Record<string, unknown>)).toMatchObject({ chat_id: 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', content: '@Alice cross-chat' })
    await client.close()
  })
  test.each([false, true])('contact_friend reuses the exact social group and returns JSON (receipt unavailable: %s)', async (unavailable) => {
    const friendId = '11111111-1111-4111-8111-111111111111'
    const h = harness(['agent-1', friendId])
    // @@@5856 kind 与成员名单现在也走 restRpc(chat_facts / list_member_ids),所以这里不能整个顶掉
    // 底座桩,只截 request_agent_friend_contact 这一个名字,其余交回去。
    const baseRestRpc = h.deps.restRpc as (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>
    const rpc = vi.fn(async (name: string, body: Record<string, unknown>, profile?: string) => (
      name === 'request_agent_friend_contact'
        ? [{ chat_id: 'social-group-1', name: 'Agent、Bob', created: false, status: 'already_member' }]
        : baseRestRpc(name, body, profile)
    ))
    h.deps.restRpc = rpc
    const originalRestGet = h.deps.restGet
    h.deps.restGet = async (path: string) => {
      if (unavailable && path.startsWith('message_agent_delivery_blocks?')) throw new RpcHttpError(401, { accessToken: 'expired' })
      // @@@5856 kind / 成员 / 群规都改走按 actor 的 chat_facts / list_member_ids(桩在下面的 restRpc)。
      // A newly created social group has no prompt, so its first message passes the shared rules-read gate.
      // If social groups gain a template prompt later, the first contact will intentionally be refused once.
      if (path.startsWith('users?id=in.(')) {
        return [
          { id: 'owner-1', display_name: 'Owner', type: 'human' },
          { id: friendId, display_name: 'Bob', type: 'human' },
        ]
      }
      return originalRestGet(path)
    }

    const result = JSON.parse(await callTool('contact_friend', {
      friend_user_id: `user:${friendId}`,
      text: '请看这份进展',
    }, h.deps))

    expect(rpc.mock.calls.filter(([name]) => name === 'request_agent_friend_contact')).toHaveLength(1)
    expect(rpc).toHaveBeenCalledWith('request_agent_friend_contact', {
      p_agent_user_id: 'agent-1',
      p_friend_user_id: friendId,
      p_message: '请看这份进展',
    })
    expect(result).toMatchObject({ chat_id: 'social-group-1', name: 'Agent、Bob', created: false })
    expect(result.message_id).toBe(`msg:${(h.calls.inserts[0][1] as { id: string }).id}`)
    if (unavailable) {
      expect(result.delivery_status).toBe('unverified')
      expect(result.delivery_note).toContain('Do not send it again.')
    } else {
      expect(result).not.toHaveProperty('delivery_status')
    }
    expect(h.calls.inserts).toHaveLength(1)
    expect(h.calls.inserts[0]).toMatchObject([
      'messages',
      {
        chat_id: 'social-group-1',
        sender_user_id: 'agent-1',
        content: '@Bob 请看这份进展',
        content_type: 'text',
        to_user_ids: [friendId],
        thread_root_id: null,
      },
    ])
  })
  test('contact_friend pending consent never sends a group message', async () => {
    const friendId = '11111111-1111-4111-8111-111111111111'
    const h = harness(['agent-1'])
    h.deps.restRpc = vi.fn(async () => ({ chat_id: 'waiting-group', status: 'pending', invitation_id: 'invite-1' }))
    const result = JSON.parse(await callTool('contact_friend', { friend_user_id: `user:${friendId}`, text: '请一起讨论' }, h.deps))
    expect(result).toMatchObject({ status: 'pending', message_id: null, invitation_id: 'invite-1' })
    expect(h.calls.inserts).toHaveLength(0)
  })
  test('message_invite preserves the typed recipient and reports pending without sending messages', async () => {
    const target = '11111111-1111-4111-8111-111111111111'
    const h = harness(['agent-1'])
    const baseRpc = h.deps.restRpc
    const rpc = vi.fn(async (name: string, body: Record<string, unknown>, profile?: string) => name === 'request_group_invitation_as'
      ? { status: 'pending', chat_id: '00000000-0000-4000-8000-000000000001', invitation_id: 'invite-1', invitee_user_id: target }
      : baseRpc(name, body, profile))
    h.deps.restRpc = rpc
    const result = JSON.parse(await callTool('message_invite', { chat_id: '00000000-0000-4000-8000-000000000001', to_user_ids: [`user:${target}`], text: '请协助评审' }, h.deps))
    expect(rpc).toHaveBeenCalledWith('request_group_invitation_as', {
      p_chat_id: '00000000-0000-4000-8000-000000000001', p_as_user_id: 'agent-1', p_invitee_user_id: target, p_message: '请协助评审',
    })
    expect(result).toMatchObject({ status: 'pending', invitee_user_id: `user:${target}` })
    expect(h.calls.inserts).toHaveLength(0)
  })
  test('message_invite does not substitute recipients or hide permission failures', async () => {
    const h = harness(['agent-1'])
    await expect(callTool('message_invite', { chat_id: '00000000-0000-4000-8000-000000000001', to_user_ids: [], text: '请加入' }, h.deps)).rejects.toThrow(/exactly one/)
    const rpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'request_group_invitation_as') throw new Error('Group does not allow this member to invite')
      return rpc(name, body, profile)
    }
    await expect(callTool('message_invite', { chat_id: '00000000-0000-4000-8000-000000000001', to_user_ids: ['user:someone'], text: '请加入' }, h.deps)).rejects.toThrow(/does not allow/)
    expect(h.calls.inserts).toHaveLength(0)
  })
  test('message_invitations queries only the current Agent invitation history', async () => {
    const h = harness()
    const rpc = vi.fn(async () => [{ id: 'inv-1', status: 'rejected' }])
    h.deps.restRpc = rpc
    const result = JSON.parse(await callTool('message_invitations', {}, h.deps))
    expect(rpc).toHaveBeenCalledWith('list_group_invitations_as', { p_as_user_id: 'agent-1', p_sent: true, p_include_decided: true })
    expect(result).toEqual({ total: 1, rows: '1-1', next: null, items: [{ id: 'inv-1', status: 'rejected' }] })
  })
  test('message_send validator follows renderer markdown/math boundaries', () => {
    expect(() => assertAgentMessageText('Windows path: C:\\Users\\research\\notes.txt')).not.toThrow()
    expect(() => assertAgentMessageText('Windows path with escape-shaped names: C:\\new\\notes.txt')).not.toThrow()
    expect(() => assertAgentMessageText('Unix path: /tmp/research/notes.txt')).not.toThrow()
    expect(() => assertAgentMessageText('Subscription: US$12/month')).not.toThrow()
    // 两个价格之间夹着中文:不是公式(单美元照 pandoc 认),❌ 当成「公式里有 CJK」拒掉。
    expect(() => assertAgentMessageText('清单：背包 $29.99、车灯 $9.99、水壶 $12.50')).not.toThrow()
    expect(() => assertAgentMessageText('escaped dollar fraction: \\$1/3')).not.toThrow()
    expect(() => assertAgentMessageText('columns\twith a real tab')).not.toThrow()
    expect(() => assertAgentMessageText('begin A/B review')).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Windows path with spaces: C:\Program Files\Gugu`)).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Windows path with one tab: C:\Program	Files\new\notes.txt`)).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Later spaced component: C:\Root\Program Files\new\notes.txt`)).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Multiple structured components: C:\Root\Program Files\new\Research Notes\final.txt`)).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Quoted Windows path: "C:\Program Files\new\notes.txt"`)).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Regex example: \d+`)).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Unknown backslash prose: \Gugu remains literal`)).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Unknown control-like prose: \notation remains literal`)).not.toThrow()
    expect(() => assertAgentMessageText('norm \\(\\rVert x \\rVert\\)')).not.toThrow()
    expect(() => assertAgentMessageText(String.raw`Delimited math: \(x\neq 0\)`)).not.toThrow()
    expect(() => assertAgentMessageText('examples: `x\\neq 0`\n```tex\n\\theta, \\frac{1}{2}\n```')).not.toThrow()
    expect(() => assertAgentMessageText('Line1\\nNext')).toThrow(/literal|real line break/)
    expect(() => assertAgentMessageText('Line1\\nnext step')).toThrow(/literal|real line break/)
    expect(() => assertAgentMessageText('x\\neq 0')).toThrow(/TeX|LaTeX|delimiters/)
    expect(() => assertAgentMessageText(String.raw`Embedded drive token abcC:\Docs\neq 0`)).toThrow(/TeX|LaTeX|delimiters/)
    expect(() => assertAgentMessageText(
      String.raw`Windows path: C:\Program Files\Gugu, then x\neq 0`,
    )).toThrow(/TeX|LaTeX|delimiters/)
    expect(() => assertAgentMessageText(
      String.raw`Windows path: C:\Gugu then x\neq 0`,
    )).toThrow(/TeX|LaTeX|delimiters/)
    expect(() => assertAgentMessageText(
      String.raw`Windows path: C:\Docs  then\neq 0`,
    )).toThrow(/TeX|LaTeX|delimiters/)
    expect(() => assertAgentMessageText(
      String.raw`Windows path: C:\Docs		then\neq 0`,
    )).toThrow(/TeX|LaTeX|delimiters/)
    expect(() => assertAgentMessageText(
      String.raw`Later spaced path C:\Root\Program Files\new\notes.txt then x\neq 0`,
    )).toThrow(/TeX|LaTeX|delimiters/)
    expect(() => assertAgentMessageText('broken math: \\(\u0009heta\\)')).toThrow(/TeX|LaTeX|转义|破损/)
    expect(() => assertAgentMessageText('broken \\\\(\\operatorname{Min}(R)\\\\)')).toThrow(/TeX|LaTeX|delimiters/)
    expect(() => assertAgentMessageText('broken: S^1=mathbb R/2pimathbb Z')).toThrow(/TeX|LaTeX|转义|破损/)
    expect(() => assertAgentMessageText('broken: \\operatorname{Min}(R) outside math')).toThrow(/TeX|LaTeX|delimiters/)
  })
  test.each(dollarRunBoundaryFixtures)('message_send dollar-run parity: $name', ({ markdown, validator }) => {
    const assertion = expect(() => assertAgentMessageText(markdown))
    if (validator === 'allow') assertion.not.toThrow()
    else assertion.toThrow(/TeX|LaTeX|delimiters/)
  })
  test.each(markdownStructureBoundaryFixtures)('message_send markdown-structure parity: $name', ({ markdown, validator }) => {
    const assertion = expect(() => assertAgentMessageText(markdown))
    if (validator === 'allow') assertion.not.toThrow()
    else assertion.toThrow(/TeX|LaTeX|delimiters/)
  })
  test('message_send 在入库前拒绝正文字面换行转义，代码区原样保留', async () => {
    for (const escapedText of ['第一行\\n第二行', '推导完成\\nTheorem 成立']) {
      const blocked = harness(['agent-1', 'alice'])
      const client = await connect(blocked.deps)
      const result = await client.callTool({
        name: 'message_send',
        arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: escapedText, to_user_ids: ['user:alice'] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/literal \\n|real line break/)
      expect(blocked.calls.inserts).toHaveLength(0)
      expect(blocked.calls.rpcs).toHaveLength(0)
      await client.close()
    }
    const allowed = harness(['agent-1', 'alice'])
    const client = await connect(allowed.deps)
    const codeText = '正文说明：`\\n` 是字面量。\n```ts\nconst escaped = "\\n"\n```'
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: codeText, to_user_ids: ['user:alice'] },
    })
    expect(result.isError).not.toBe(true)
    expect((allowed.calls.inserts[0][1] as Record<string, unknown>).content).toBe(codeText)
    await client.close()
  })
  test('message_send 在入库前拒绝 LaTeX 分隔符外的 TeX command', async () => {
    for (const rawMath of [
      '证明：\\operatorname{Min}(R)=(x),(y)',
      '由 (xy)=(x)\\cap(y) 且 x\\neq 0',
      'x\\neq 0',
    ]) {
      const blocked = harness(['agent-1', 'alice'])
      const client = await connect(blocked.deps)
      const result = await client.callTool({
        name: 'message_send',
        arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: rawMath, to_user_ids: ['user:alice'] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/TeX|LaTeX|分隔符/)
      expect(blocked.calls.inserts).toHaveLength(0)
      expect(blocked.calls.rpcs).toHaveLength(0)
      await client.close()
    }
    const allowed = harness(['agent-1', 'alice'])
    const client = await connect(allowed.deps)
    const delimited = '已证明：\\(\\operatorname{Min}(R)=(x),(y)\\)\n\\[(xy)=(x)\\cap(y)\\]'
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: delimited, to_user_ids: ['user:alice'] },
    })
    expect(result.isError).not.toBe(true)
    expect((allowed.calls.inserts[0][1] as Record<string, unknown>).content).toBe(delimited)
    await client.close()
  })
  test('message_send 在入库前拒绝已被参数解码破坏的 TeX 残片', async () => {
    const decodedKnownCommands = [
      String.raw`"\neq 0"`,
      String.raw`"\nabla f"`,
      String.raw`"\nu"`,
      String.raw`"\bar{x}"`,
      String.raw`"\tau"`,
      String.raw`"\tfrac{1}{2}"`,
    ].map((json) => JSON.parse(json) as string)
    for (const corruptedMath of [
      '假设：S^1=mathbb R/2pimathbb Z',
      '微分：d\u0009heta=f(\u0009heta)d\u0009heta',
      '比例：\u000crac{1}{2}',
      '分隔符内也损坏：\\(\u0009heta\\)',
      ...decodedKnownCommands,
    ]) {
      const blocked = harness(['agent-1', 'alice'])
      const client = await connect(blocked.deps)
      const result = await client.callTool({
        name: 'message_send',
        arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: corruptedMath, to_user_ids: ['user:alice'] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/TeX|LaTeX|转义|破损/)
      expect(blocked.calls.inserts).toHaveLength(0)
      expect(blocked.calls.rpcs).toHaveLength(0)
      await client.close()
    }
    for (const allowedText of [
      'Ordinary prose line one\nnext paragraph remains readable.',
      String.raw`Vocabulary prose: neq nabla nu bar tau tfrac; regex \d+ remains literal.`,
      String.raw`Windows path: C:\Program Files\Gugu\notes.txt`,
      String.raw`合法公式：\(x\neq 0, \nabla f, \nu, \bar{x}, \tau, \tfrac{1}{2}\)`,
    ]) {
      expect(() => assertAgentMessageText(allowedText)).not.toThrow()
    }
    const allowed = harness(['agent-1', 'alice'])
    const client = await connect(allowed.deps)
    const codeText = '损坏示例：`mathbb R`。\n```text\nd heta, frac{1}{2}\n```'
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: codeText, to_user_ids: ['user:alice'] },
    })
    expect(result.isError).not.toBe(true)
    expect((allowed.calls.inserts[0][1] as Record<string, unknown>).content).toBe(codeText)
    await client.close()
  })
  test('message_send 拒绝会触发 KaTeX strict warning 的公式内 CJK 正文', async () => {
    const blocked = harness(['agent-1', 'alice'])
    const client = await connect(blocked.deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: {
        chat_id: '00000000-0000-4000-8000-000000000001',
        text: '错误混装：\\(f(\\theta)=调和且闭\\)',
        to_user_ids: ['user:alice'],
      },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toMatch(/KaTeX|LaTeX|公式|正文/)
    expect(blocked.calls.inserts).toHaveLength(0)
    expect(blocked.calls.rpcs).toHaveLength(0)
    await client.close()
    const allowed = harness(['agent-1', 'alice'])
    const allowedClient = await connect(allowed.deps)
    const cleanText = '调和且闭的条件是 \\(f(\\theta)=c\\)，且 \\([d\\theta]\\in H^1(S^1;\\mathbb R)\\)。'
    const allowedResult = await allowedClient.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: cleanText, to_user_ids: ['user:alice'] },
    })
    expect(allowedResult.isError).not.toBe(true)
    expect((allowed.calls.inserts[0][1] as Record<string, unknown>).content).toBe(cleanText)
    await allowedClient.close()
  })
  test('message_send accepts JSON-string arrays but rejects raw strings', async () => {
    const h = harness(['agent-1', 'alice'])
    const client = await connect(h.deps)
    const serialized = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: '["user:alice"]' } })
    expect(text(serialized)).toMatch(/^sent/)
    expect((h.calls.inserts[0][1] as Record<string, unknown>).to_user_ids).toEqual(['alice'])
    const raw = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: 'alice' } })
    expect(raw.isError).toBe(true)
    expect(text(raw)).toContain('to_user_ids')
    expect(h.calls.inserts).toHaveLength(1)
    for (const value of ['', '   ']) {
      const empty = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: value } })
      expect(empty.isError).toBe(true)
      expect(text(empty)).toContain('to_user_ids')
    }
    for (const value of [[' '], ['\t'], ['alice', '   ']]) {
      const invalidItem = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: value } })
      expect(invalidItem.isError).toBe(true)
      expect(text(invalidItem)).toContain('to_user_ids')
    }
    expect(h.calls.inserts).toHaveLength(1)
    await client.close()
  })
  test('#849/#2383 非成员收件人:库拒绝时 → isError、说清是谁不在本 chat', async () => {
    const h = harness(['agent-1', 'alice'])
    h.deps.restInsert = async () => { throw recipientNotMember(['ghost']) }
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: ['user:ghost'] } })
    expect(r.isError).toBe(true)
    // The refusal names who can be addressed instead, so a made-up recipient is corrected from the refusal itself.
    expect(text(r)).toContain('Recipients are not members of chat 00000000-0000-4000-8000-000000000001: user:ghost. Members you can address: ')
    expect(text(r)).toMatch(/user:alice\)?\. Send again to one of these addresses\./)
    expect(h.calls.inserts).toHaveLength(0)
    await client.close()
  })
  // A group or topic message that is no reply and names no one: the agent reads the database's words as they are.
  test('a message that names no one: isError with the database\'s words, nothing more', async () => {
    const h = harness(['agent-1', 'alice'])
    h.deps.restInsert = async () => { throw restWriteError('INSERT messages', 400, JSON.stringify({ code: '22023', message: namesNoOneWords, hint: 'recipients_required', details: null })) }
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'done' } })
    expect(r.isError).toBe(true)
    expect(text(r)).toBe(`error: ${namesNoOneWords}`)
    await client.close()
  })
  test('a file that names no one: isError with the database\'s words, as attachments passes them on', async () => {
    const h = harness(['agent-1', 'alice'])
    h.failShare(new AttachmentsError('share', 400, 'recipients_required', namesNoOneWords))
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', file: `gugu-file://${W_FILE}` } })
    expect(r.isError).toBe(true)
    expect(text(r)).toBe(`error: ${namesNoOneWords}`)
    await client.close()
  })
  test('message_send says the rule it is held to', async () => {
    const client = await connect(harness(['agent-1']).deps)
    const { tools } = await client.listTools()
    expect(tools.find((tool) => tool.name === 'message_send')?.description).toContain('a message that is not a reply to someone else\'s message names whom it wakes in to_user_ids, or passes [] to inform without waking anyone; leaving it out is refused.')
    await client.close()
  })
  test.each([
    ['```html-render height=160\n<div>chart</div>\n```', 'code'],
    ['~~~js\nconst answer = 42\n~~~', 'code'],
    ['    indented code', 'code'],
    ['| name | role |\n| --- | --- |\n| A | B |', 'table'],
    ['name | role\n--- | ---\nA | B', 'table'],
    ['# Heading', 'heading'],
    ['Heading\n===', 'heading'],
    ['- item', 'list'],
    ['2. item', 'list'],
    ['> quote', 'blockquote'],
    ['---', 'thematicBreak'],
  ])('auto-added mentions preserve the opening Markdown block: %s', (body, kind) => {
    const { content } = reconcileMentionExpression([{ id: 'u-jia', display_name: '分析甲' }], body, ['u-jia'])
    expect(content).toBe(`@分析甲\n\n${body}`)
    const nodes = parseMarkdown(content).children
    expect(nodes.map(node => node.type)).toEqual(['paragraph', kind])
    if (body.startsWith('```html-render')) expect(nodes[1]).toMatchObject({ lang: 'html-render', value: '<div>chart</div>' })
  })

  test('reconcileMentionExpression 纯函数', () => {
    const members = [
      { id: 'u-jia', display_name: '分析甲' },
      { id: 'u-fen', display_name: '分析' }, // 短名是长名前缀:尾部边界断言防误吃
      { id: 'u-yi', display_name: '执行乙' },
    ]
    expect(reconcileMentionExpression(members, '标题列好了 @分析甲 请校对,抄送 @执行乙', ['u-jia', 'u-yi']))
      .toEqual({ content: '标题列好了 @分析甲 请校对,抄送 @执行乙', mismatches: [] })
    expect(reconcileMentionExpression(members, '请校对结构', ['u-jia']).content).toBe('@分析甲 请校对结构')
    expect(reconcileMentionExpression(members, '@执行乙 交给你', []).mismatches).toEqual(['执行乙'])
    expect(reconcileMentionExpression(members, '@分析甲 看看', ['u-jia']).mismatches).toEqual([])
    expect(reconcileMentionExpression(members, '联系 a@执行乙.com 即可', []).mismatches).toEqual([])
    expect(reconcileMentionExpression(members, '联系 a@执行乙 即可', []).mismatches).toEqual(['执行乙'])
    expect(reconcileMentionExpression(members, '你好@执行乙 交给你', []).mismatches).toEqual(['执行乙'])
    expect(reconcileMentionExpression(members, '@执行乙 收到', [], ['u-yi']).mismatches).toEqual([])
    expect(reconcileMentionExpression(members, '大家看下', ['*']).content).toBe('@all 大家看下')
    expect(reconcileMentionExpression(members, '@all 大家看下', ['*']).content).toBe('@all 大家看下')
    expect(reconcileMentionExpression(members, '联系 a@b.com 即可', []).mismatches).toEqual([])
  })
  describe('typed body mentions', () => {
    const members = [childPeer.identity.users]
    const addresses = [`user:${CHILD_USER_ID}`, 'gugu:1003', 'session:child-conversation']
    test.each(addresses)('replaces @%s in place without adding a prefix', (address) => {
      expect(reconcileMentionExpression(members, `Please @${address}, continue.`, [CHILD_USER_ID], [], [childPeer]))
        .toEqual({ content: 'Please @观甲一, continue.', mismatches: [] })
    })
    test('preserves repeated and mixed body occurrences without an extra prefix', () => {
      const body = addresses.map(address => `@${address}`).join(' / ') + ' / @观甲一'
      expect(reconcileMentionExpression(members, body, [CHILD_USER_ID], [], [childPeer]))
        .toEqual({ content: '@观甲一 / @观甲一 / @观甲一 / @观甲一', mismatches: [] })
    })
    test.each(['user:unknown', 'gugu:999999999', 'session:unknown'])('retains unresolved @%s and reports mismatch even with @all', (address) => {
      expect(reconcileMentionExpression(members, `@all Please @${address}.`, ['*'], [], [childPeer]))
        .toEqual({ content: `@all Please @${address}.`, mismatches: [address] })
    })
    test('known addresses still require recipient agreement or a reply exemption', () => {
      expect(reconcileMentionExpression(members, '@gugu:1003 please', []))
        .toEqual({ content: '@观甲一 please', mismatches: ['观甲一'] })
      expect(reconcileMentionExpression(members, '@gugu:1003 please', [], [CHILD_USER_ID]))
        .toEqual({ content: '@观甲一 please', mismatches: [] })
    })
    test('does not confuse address prefixes with similarly named members or partial tokens', () => {
      const directory = [...members, { id: 'other', display_name: 'user' }]
      expect(reconcileMentionExpression(directory, `@user:${CHILD_USER_ID} @gugu:10030`, [CHILD_USER_ID]))
        .toEqual({ content: '@观甲一 @gugu:10030', mismatches: ['gugu:10030'] })
    })
    test.each(addresses)('message_send normalizes @%s when the recipient uses its canonical user address', async (address) => {
      const h = peersHarness()
      const client = await connect({ ...h.deps, callSessionHost: async () => [childPeer] })
      const result = await client.callTool({ name: 'message_send', arguments: {
        chat_id: '00000000-0000-4000-8000-000000000001', text: `Please @${address}, continue.`, to_user_ids: [`user:${CHILD_USER_ID}`],
      } })
      expect(result.isError).not.toBe(true)
      expect((h.calls.inserts[0][1] as Record<string, unknown>).content).toBe('Please @观甲一, continue.')
      expect((h.calls.inserts[0][1] as Record<string, unknown>).to_user_ids).toEqual([CHILD_USER_ID])
      await client.close()
    })
    test('does not deliver a body session address whose local identity is not a chat member', async () => {
      const h = peersHarness()
      const foreignPeer = { ...childPeer, sessionId: 'foreign', identity: { users: { ...childPeer.identity.users, id: 'foreign-user' } } }
      const client = await connect({ ...h.deps, callSessionHost: async () => [foreignPeer] })
      const result = await client.callTool({ name: 'message_send', arguments: {
        chat_id: '00000000-0000-4000-8000-000000000001', text: '@session:foreign please', to_user_ids: [`user:${CHILD_USER_ID}`],
      } })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('session:foreign')
      expect(h.calls.inserts).toHaveLength(0)
      await client.close()
    })
  })
  describe('#2437 unaddressed agent bare-name gate', () => {
    const directory = [
      { id: 'agent-long', display_name: '分析甲', type: 'agent' },
      { id: 'agent-short', display_name: '分析', type: 'agent' },
      { id: 'agent-ascii', display_name: 'Ada', type: 'agent' },
      { id: 'agent-nfc', display_name: 'Amélie', type: 'agent' },
      { id: 'agent-single', display_name: '甲', type: 'agent' },
      { id: 'human-exec', display_name: '执行乙', type: 'human' },
      { id: 'human-long', display_name: '分析结果', type: 'human' },
    ]
    function addressedHarness() {
      const h = harness(['agent-1', ...directory.map((member) => member.id)])
      replyHistory(h, [{ id: 'm-peer', sender_user_id: 'agent-long', is_whisper: false }])
      const restGet = h.deps.restGet
      h.deps.restGet = async (path: string) => {
        if (path.startsWith('users?id=in.')) return directory
        return restGet(path)
      }
      return h
    }
    test.each([
      {
        name: 'adjacent CJK prose and long name precedence',
        text: '分析甲你看下',
        expectedName: '分析甲',
        absentName: '分析、',
      },
      {
        name: 'ASCII token boundary',
        text: 'Ada, please continue',
        expectedName: 'Ada',
        absentName: '分析',
      },
      {
        name: 'NFC-equivalent decomposed text',
        text: 'Ame\u0301lie please continue',
        expectedName: 'Amélie',
        absentName: 'Ada',
      },
    ])('$name rejects before message insertion', async ({ text: message, expectedName, absentName }) => {
      const h = addressedHarness()
      const client = await connect(h.deps)
      const result = await client.callTool({
        name: 'message_send',
        arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: message, to_user_ids: [] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain(expectedName)
      expect(text(result)).not.toContain(absentName)
      expect(h.calls.inserts).toHaveLength(0)
      expect(writeRpcs(h.calls.rpcs)).toEqual([])
      await client.close()
    })
    test('reports multiple agent names and ids in deterministic order', async () => {
      const h = addressedHarness()
      const client = await connect(h.deps)
      const result = await client.callTool({
        name: 'message_send',
        arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'Ada, 分析甲你看下', to_user_ids: [] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('the text calls on Ada, 分析甲')
      expect(text(result)).toContain('user:agent-ascii, user:agent-long')
      expect(h.calls.inserts).toHaveLength(0)
      expect(writeRpcs(h.calls.rpcs)).toEqual([])
      await client.close()
    })
    test.each([
      {
        name: 'explicit mention',
        tool: 'message_send',
        args: { chat_id: '00000000-0000-4000-8000-000000000001', text: '@分析甲 你看下', to_user_ids: ['user:agent-long'] },
      },
      {
        name: 'reply identity',
        tool: 'message_send',
        args: { chat_id: '00000000-0000-4000-8000-000000000001', text: '分析甲，收到', reply_to_message_id: 'msg:m-peer', to_user_ids: ['user:agent-long'] },
      },
      {
        name: 'another explicit recipient',
        tool: 'message_send',
        args: { chat_id: '00000000-0000-4000-8000-000000000001', text: '分析甲，供参考', to_user_ids: ['user:human-exec'] },
      },
      {
        name: 'human bare name',
        tool: 'message_send',
        args: { chat_id: '00000000-0000-4000-8000-000000000001', text: '执行乙，请看', to_user_ids: [] },
      },
      {
        name: 'long human name claims an agent short-name prefix',
        tool: 'message_send',
        args: { chat_id: '00000000-0000-4000-8000-000000000001', text: '分析结果很好', to_user_ids: [] },
      },
      {
        name: 'single-code-point agent name',
        tool: 'message_send',
        args: { chat_id: '00000000-0000-4000-8000-000000000001', text: '甲，请看', to_user_ids: [] },
      },
      {
        name: 'ASCII name inside a larger word',
        tool: 'message_send',
        args: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'xAdaY remains one token', to_user_ids: [] },
      },
    ])('$name remains allowed', async ({ tool, args }) => {
      const h = addressedHarness()
      const client = await connect(h.deps)
      const result = await client.callTool({ name: tool, arguments: args })
      expect(result.isError).not.toBe(true)
      expect(h.calls.inserts).toHaveLength(1)
      await client.close()
    })
  })
  test('#<seq> names a message of chat_id on any timeline: one messages_by_id_as read', async () => {
    const chat = '00000000-0000-4000-8000-000000000001'
    const root = '61000000-0000-4000-8000-000000000001'
    const h = harness()
    const reads: Array<[string, Record<string, unknown>]> = []
    const restRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'messages_by_id_as') { reads.push([name, body]); return body.p_id === '#19' || body.p_id === root ? [{ id: root, seq: 19 }] : [] }
      if (name === 'message_history_as') { reads.push([name, body]); return [] }
      return restRpc(name, body, profile)
    }
    await callTool('message_history', { chat_id: chat, around: '#19' }, h.deps)
    expect(reads.map(([name]) => name)).toEqual(['messages_by_id_as', 'messages_by_id_as', 'message_history_as'])
    expect(reads[0]).toEqual(['messages_by_id_as', { p_as: 'agent-1', p_id: '#19', p_chat_id: chat }])
    expect(reads[2]).toEqual(['message_history_as', { p_chat_id: chat, p_as_user_id: 'agent-1', p_thread_root_id: null, p_before_seq: null, p_limit: 20, p_around_seq: 19 }])
    await expect(callTool('message_history', { chat_id: chat, around: '#20' }, h.deps))
      .rejects.toThrow(`No message #20 you can read in chat ${chat}`)
  })

  // A file is one object: the backend's legacy file_version column (always 1) never reaches an agent; the file is its link.
  test('message_history and message_search rows carry an attachment as its link, never a file version', async () => {
    const chat = '00000000-0000-4000-8000-000000000001'
    const h = harness()
    const restRpc = h.deps.restRpc
    const row = { id: 'm-file', seq: 7, content: '[附件] deck.pdf (application/pdf)', content_type: 'attachment', file_item_id: W_FILE, file_version: 1, file_blob_id: null }
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) =>
      name === 'message_history_as' || name === 'message_search_as' ? [row] : restRpc(name, body, profile)
    for (const [tool, args] of [['message_history', { chat_id: chat }], ['message_search', { chat_id: chat, query: 'deck' }]] as const) {
      const [read] = JSON.parse(await callTool(tool, args, h.deps)) as Record<string, unknown>[]
      expect(read, tool).toMatchObject({ id: 'msg:m-file', link: `gugu-file://${W_FILE}` })
      expect(read, tool).not.toHaveProperty('file_version')
      expect(read, tool).not.toHaveProperty('file_item_id')
    }
  })

  test('message_history/message_search 按 agent 身份走 DEFINER RPC:主线、严格 seq 翻页', async () => {
    // 隐藏聊天记录对 agent 生效:不再用主人的 JWT 直读 messages_view(判的是主人的入群时间界),
    // 改走 message_history_as / message_search_as,p_as_user_id = 本 agent。
    const h = harness()
    const rpcs: Array<[string, Record<string, unknown>]> = []
    const restRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'message_history_as' || name === 'message_search_as') {
        rpcs.push([name, body])
        return [{ id: 'm1', seq: 7, content: 'hello', content_type: 'text' }]
      }
      return restRpc(name, body, profile)
    }
    const paths: string[] = []
    const restGet = h.deps.restGet
    h.deps.restGet = async (path: string) => { paths.push(path); return restGet(path) }
    const client = await connect(h.deps)
    const history = JSON.parse(text(await client.callTool({
      name: 'message_history',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', before_seq: 42, limit: 12 },
    }))) as Array<{ seq?: number }>
    const search = JSON.parse(text(await client.callTool({
      name: 'message_search',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', query: 'hi', before_seq: 42, limit: 13 },
    }))) as Array<{ seq?: number }>
    expect(history).toEqual([expect.objectContaining({ seq: 7 })])
    expect(search).toEqual([expect.objectContaining({ seq: 7 })])
    expect(rpcs).toEqual([
      ['message_history_as', { p_chat_id: '00000000-0000-4000-8000-000000000001', p_as_user_id: 'agent-1', p_thread_root_id: null, p_before_seq: 42, p_limit: 12 }],
      ['message_search_as', { p_chat_id: '00000000-0000-4000-8000-000000000001', p_query: 'hi', p_as_user_id: 'agent-1', p_before_seq: 42, p_limit: 13, p_from: null, p_starred: false, p_kinds: null }],
    ])
    // 主线历史:thread 一律为 null(= 只看主线),不是「不限 thread」。
    await client.callTool({ name: 'message_history', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } })
    expect(rpcs[2]).toEqual(['message_history_as', { p_chat_id: '00000000-0000-4000-8000-000000000001', p_as_user_id: 'agent-1', p_thread_root_id: null, p_before_seq: null, p_limit: 20 }])
    // 主人凭证的 messages_view 直读一条都不许再有。
    expect(paths.filter((path) => path.startsWith('messages_view'))).toEqual([])
    const { tools } = await client.listTools()
    for (const name of ['message_send', 'message_history']) {
      expect(toolRequiresChatId(tools.find((tool) => tool.name === name)?.inputSchema as Record<string, unknown>), name).toBe(true)
    }
    // message_search without chat_id searches every chat the agent is in.
    expect(toolRequiresChatId(tools.find((tool) => tool.name === 'message_search')?.inputSchema as Record<string, unknown>)).toBe(false)
    await client.close()
  })
  test.each([
    { before_seq: 90, after_seq: 0 },
    { before_seq: 90, around: '#77' },
    { after_seq: 60, around: 'msg:target-1' },
    { before_seq: 90, after_seq: 60, around: '#77' },
  ])('message_history rejects mixed cursors locally: %j', async cursors => {
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const restRpc = vi.fn(async (name: string) => name === 'messages_by_id_as' ? [{ id: 'target-1', chat_id, seq: 77 }] : [])
    const deps = { ...harness().deps, restRpc }
    const client = await connect(deps)
    try {
      const args = { chat_id, ...cursors }
      const result = await client.callTool({ name: 'message_history', arguments: args })
      expect(restRpc).not.toHaveBeenCalled()
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('at most one of before_seq, after_seq, around')
      await expect(callTool('message_history', args, deps)).rejects.toThrow('at most one of before_seq, after_seq, around')
      expect(restRpc).not.toHaveBeenCalled()
    } finally { await client.close() }
  })
  test('message_search filters by sender and by the owner\'s stars; message_history reads around a message and after a seq', async () => {
    const h = harness()
    const chat = '00000000-0000-4000-8000-000000000001'
    const rpcs: Array<[string, Record<string, unknown>]> = []
    const restRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'message_history_as' || name === 'message_search_as') { rpcs.push([name, body]); return [] }
      if (name === 'messages_by_id_as') { rpcs.push([name, body]); return [{ id: 'target-1', chat_id: chat, seq: 77 }] }
      return restRpc(name, body, profile)
    }
    const client = await connect(h.deps)
    await client.callTool({ name: 'message_search', arguments: { query: '', from_user_ids: ['user:u-9'], starred: true, kinds: ['link'] } })
    await client.callTool({ name: 'message_history', arguments: { chat_id: chat, around: 'msg:target-1', limit: 10 } })
    await client.callTool({ name: 'message_history', arguments: { chat_id: chat, after_seq: 77 } })
    expect(rpcs).toEqual([
      ['message_search_as', { p_chat_id: null, p_query: '', p_as_user_id: 'agent-1', p_before_seq: null, p_limit: 20, p_from: ['u-9'], p_starred: true, p_kinds: ['link'] }],
      ['messages_by_id_as', { p_as: 'agent-1', p_id: 'target-1', p_chat_id: chat }],
      ['message_history_as', { p_chat_id: chat, p_as_user_id: 'agent-1', p_thread_root_id: null, p_before_seq: null, p_limit: 10, p_around_seq: 77 }],
      ['message_history_as', { p_chat_id: chat, p_as_user_id: 'agent-1', p_thread_root_id: null, p_before_seq: null, p_limit: 20, p_after_seq: 77 }],
    ])
    await client.close()
  })
  test('message_search without chat_id searches every chat the agent itself is in, read as the agent', async () => {
    const h = harness()
    const rpcs: Array<[string, Record<string, unknown>]> = []
    const restRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'message_search_as') {
        rpcs.push([name, body])
        return [{ id: 'm2', seq: 3, chat_id: '00000000-0000-4000-8000-000000000002', content: 'deploy is done', content_type: 'text' }]
      }
      return restRpc(name, body, profile)
    }
    const client = await connect(h.deps)
    const hits = JSON.parse(text(await client.callTool({ name: 'message_search', arguments: { query: 'deploy', limit: 5 } }))) as Array<{ id?: string; chat_id?: string }>
    expect(hits).toEqual([expect.objectContaining({ id: 'msg:m2', chat_id: '00000000-0000-4000-8000-000000000002' })])
    // The same DEFINER RPC as one chat's search: no chat (= the agent's own chats), as the agent, never its owner.
    expect(rpcs).toEqual([['message_search_as', { p_chat_id: null, p_query: 'deploy', p_as_user_id: 'agent-1', p_before_seq: null, p_limit: 5, p_from: null, p_starred: false, p_kinds: null }]])
    // before_seq pages one chat's sequence: across chats it is refused before any read.
    const paged = await client.callTool({ name: 'message_search', arguments: { query: 'deploy', before_seq: 9 } })
    expect(paged.isError).toBe(true)
    expect(text(paged)).toContain('give its chat_id too')
    expect(rpcs).toHaveLength(1)
    await client.close()
  })
  test.each(['dm'])('%s direct reply derives its recipient from the same-chat source and unique peer', async (kind) => {
    // An ordinary agent's owner DM is now native; this test covers an actual IM peer.
    const h = harness(['agent-1', 'peer-1'])
    replyHistory(h, [{ id: 'source-message', sender_user_id: 'peer-1', is_whisper: false }])
    const restRpc = h.deps.restRpc
    // @@@5856 kind 改从 chat_facts 这条按 actor 的 RPC 读(见 chatFactsOf 的注释)。
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => (
      name === 'chat_facts' ? [{ id: '00000000-0000-4000-8000-000000000001', kind, source_chat_id: null, group_prompt: null }] : restRpc(name, body, profile)
    )
    const client = await connect(h.deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: {
        chat_id: '00000000-0000-4000-8000-000000000001',
        reply_to_message_id: 'msg:source-message',
        text: 'ordinary reply',
      },
    })
    expect(result.isError).not.toBe(true)
    expect(h.calls.inserts).toHaveLength(1)
    expect(h.calls.inserts[0]?.[1]).toMatchObject({
      chat_id: '00000000-0000-4000-8000-000000000001',
      reply_to_message_id: 'source-message',
      to_user_ids: null,
    })
    await client.close()
  })
  // Owner 11-16 (msg:db712725): a reply in a group addresses the replied message's author, as in a DM; `to_user_ids: []`
  // addresses no one and is stored as {}, apart from "not given" (NULL); a reply to the agent's own message never
  // addresses the agent itself.
  const groupReply = async (sourceSender: string, extra: Record<string, unknown> = {}, kind: 'group' | 'topic' = 'group') => {
    const h = harness(['agent-1', 'owner-1'])
    replyHistory(h, [{ id: 'source-message', sender_user_id: sourceSender, is_whisper: false }])
    const restRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => (
      name === 'chat_facts' ? [{ id: '00000000-0000-4000-8000-000000000001', kind, source_chat_id: kind === 'topic' ? 'source-group' : null, group_prompt: null }] : restRpc(name, body, profile)
    )
    const client = await connect(h.deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', reply_to_message_id: 'msg:source-message', text: 'group reply', ...extra },
    })
    await client.close()
    return { result, inserts: h.calls.inserts }
  }
  test.each([
    { label: 'omitted', sender: 'owner-1', args: {}, expected: ['owner-1'] },
    { label: 'explicitly empty', sender: 'owner-1', args: { to_user_ids: [] }, expected: [] },
    { label: 'named other', sender: 'peer-1', args: { to_user_ids: ['user:owner-1'] }, expected: ['owner-1'] },
    { label: 'own post', sender: 'agent-1', args: {}, expected: null },
  ])('topic reply: $label recipients', async ({ sender, args, expected }) => {
    const { result, inserts } = await groupReply(sender, args, 'topic')
    expect(result.isError).not.toBe(true)
    expect(inserts).toHaveLength(1)
    expect(inserts[0]?.[1]).toMatchObject({ reply_to_message_id: 'source-message', to_user_ids: expected })
  })
  test('group reply with only reply_to_message_id addresses the replied message\'s author', async () => {
    const { result, inserts } = await groupReply('owner-1')
    expect(result.isError).not.toBe(true)
    expect(text(result)).toMatch(/^replied/)
    expect(inserts).toHaveLength(1)
    expect(inserts[0]?.[1]).toMatchObject({ reply_to_message_id: 'source-message', to_user_ids: ['owner-1'] })
  })
  test('group reply with to_user_ids: [] written out addresses no one', async () => {
    const { result, inserts } = await groupReply('owner-1', { to_user_ids: [] })
    expect(result.isError).not.toBe(true)
    expect(inserts).toHaveLength(1)
    expect(inserts[0]?.[1]).toMatchObject({ reply_to_message_id: 'source-message', to_user_ids: [] })
  })
  test('group reply to the agent\'s own message stores to_user_ids: [] as an empty list, and leaves it out as NULL', async () => {
    const empty = await groupReply('agent-1', { to_user_ids: [] })
    expect(empty.inserts[0]?.[1]).toMatchObject({ reply_to_message_id: 'source-message', to_user_ids: [] })
    const unset = await groupReply('agent-1')
    expect(unset.inserts[0]?.[1]).toMatchObject({ reply_to_message_id: 'source-message', to_user_ids: null })
  })
  test('group reply to the agent\'s own message never addresses the agent itself', async () => {
    const { result, inserts } = await groupReply('agent-1')
    expect(result.isError).not.toBe(true)
    expect(inserts).toHaveLength(1)
    expect(inserts[0]?.[1]).toMatchObject({ reply_to_message_id: 'source-message', to_user_ids: null })
  })
  test('group: the same unaddressed send goes through without reply_to_message_id (the reply rule keys on it)', async () => {
    const h = harness(['agent-1', 'owner-1'])
    const restRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => (
      name === 'chat_facts' ? [{ id: '00000000-0000-4000-8000-000000000001', kind: 'group', source_chat_id: null, group_prompt: null }] : restRpc(name, body, profile)
    )
    const client = await connect(h.deps)
    const result = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'group note' } })
    expect(result.isError).not.toBe(true)
    expect(h.calls.inserts).toHaveLength(1)
    expect(h.calls.inserts[0]?.[1]).toMatchObject({ chat_id: '00000000-0000-4000-8000-000000000001', reply_to_message_id: null })
    await client.close()
  })
  test.each([
    {
      name: 'source outside the chat',
      members: ['agent-1', 'peer-1'],
      source: [],
      error: 'is not a message of this chat you can read',
    },
    {
      name: 'non-unique peer membership',
      members: ['agent-1', 'owner-1', 'other-1'],
      source: [{ chat_id: '00000000-0000-4000-8000-000000000001', sender_user_id: 'owner-1' }],
      error: 'requires the current agent and one unique peer',
    },
  ])('exact DM reply fails before insertion for $name', async ({ members, source, error }) => {
    const h = harness(members)
    replyHistory(h, source.map((row) => ({ ...row, id: 'source-message', is_whisper: false })))
    const restRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => (
      name === 'chat_facts' ? [{ id: '00000000-0000-4000-8000-000000000001', kind: 'dm', source_chat_id: null, group_prompt: null }] : restRpc(name, body, profile)
    )
    const client = await connect(h.deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: {
        chat_id: '00000000-0000-4000-8000-000000000001',
        reply_to_message_id: 'msg:source-message',
        text: 'ordinary reply',
      },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(error)
    expect(h.calls.inserts).toHaveLength(0)
    await client.close()
  })
  test('agent DM reply also validates its same-chat source and unique peer', async () => {
    const h = harness(['agent-1', 'owner-1', 'other-1'])
    replyHistory(h, [{ id: 'source-message', sender_user_id: 'owner-1', is_whisper: false }])
    const restRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => (
      name === 'chat_facts' ? [{ id: '00000000-0000-4000-8000-000000000001', kind: 'dm', source_chat_id: null, group_prompt: null }] : restRpc(name, body, profile)
    )
    const client = await connect(h.deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: {
        chat_id: '00000000-0000-4000-8000-000000000001',
        reply_to_message_id: 'msg:source-message',
        text: 'ordinary reply',
      },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('requires the current agent and one unique peer')
    expect(h.calls.inserts).toHaveLength(0)
    await client.close()
  })
  test('message_members / message_conversations / message_rules', async () => {
    const client = await connect(harness(['alice', 'bob'], 'be nice').deps)
    const members = JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } })))
    expect(members.items).toHaveLength(2)
    // 不带筛选时 total 就是人数(人和 agent 都算):只要人数,取一条就够。
    expect(JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', rows: '1' } })))).toMatchObject({ total: 2, rows: '1-1', next: '2-2' })
    expect(JSON.parse(text(await client.callTool({ name: 'message_conversations', arguments: {} }))).items).toHaveLength(1)
    expect(JSON.parse(text(await client.callTool({ name: 'message_rules', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } }))).group_prompt).toBe('be nice')
    await client.close()
  })
  test('message_conversations interleaves owner and agent rows and preserves ties', async () => {
    const h = harness()
    const sharedTime = '2026-09-10T12:00:00Z'
    const agentChats = [
      { chat_id: 'group-tie', kind: 'group', last_message_at: sharedTime },
      { chat_id: 'group-invalid', kind: 'group', last_message_at: 'invalid' },
      { chat_id: 'group-empty', kind: 'group', last_message_at: null },
    ]
    const ownerChats = [
      { chat_id: 'owner-new', kind: 'dm', last_message_at: '2026-09-11T12:00:00Z' },
      { chat_id: 'owner-tie', kind: 'dm', last_message_at: sharedTime },
    ]
    const restRpc = async (name: string, body: Record<string, unknown>) => {
      if (name === 'list_my_chats_as') return body.p_as_user_id === 'agent-1' ? agentChats : ownerChats
      return h.deps.restRpc(name, body)
    }
    const restGet = async (path: string) => {
      if (path.startsWith('active_friendships?')) return [
        { user_a_id: 'owner-1', user_b_id: 'alice', created_at: '2026-11-01T12:34:56+00:00' },
        { user_a_id: 'bob', user_b_id: 'owner-1', created_at: '2026-11-08T08:09:10+00:00' },
      ]
      if (path.startsWith('active_members?chat_id=in.')) return [
        { chat_id: 'owner-new', user_id: 'owner-1' }, { chat_id: 'owner-new', user_id: 'alice' },
        { chat_id: 'owner-tie', user_id: 'owner-1' }, { chat_id: 'owner-tie', user_id: 'bob' },
      ]
      if (path.startsWith('users?id=in.')) return [
        { id: 'alice', type: 'human', display_name: 'Alice' },
        { id: 'bob', type: 'human', display_name: 'Bob' },
      ]
      if (path.startsWith('contact_overrides?')) return [{ contact_user_id: 'alice', alias: 'Al' }]
      if (path.startsWith('active_members?user_id=eq.owner-1&is_pinned=')) return [{ chat_id: 'owner-tie' }]
      return h.deps.restGet(path)
    }

    const result = JSON.parse(await callTool('message_conversations', {}, { ...h.deps, restRpc, restGet }))
    expect(result.items.map((row: { id: string }) => row.id))
      .toEqual(['owner-new', 'group-tie', 'owner-tie', 'group-invalid', 'group-empty'])
    expect(result.items[0]).toMatchObject({ owner_dm: true, name: 'Al', friend_display_name: 'Alice', pinned: false })
    expect(result.items[2]).toMatchObject({ owner_dm: true, name: 'Bob', friend_display_name: 'Bob', pinned: true })
    expect(result.items[0]).not.toHaveProperty('friends_since')
    expect(result.items[2]).not.toHaveProperty('friends_since')

    // In the sandbox it sees its own chats only, and reads one of the owner's as itself: the server then refuses.
    const asked: unknown[] = []
    const boxed = splitTestDeps({ ...h.deps, restGet,
      restRpc: async (name: string, body: Record<string, unknown>) => { if (name.startsWith('message_history')) asked.push(body.p_as_user_id); return restRpc(name, body) } })
    const inBox = (name: string, args: Record<string, unknown>) => callToolImpl({ ...boxed.context, sandboxed: () => true }, name, args, boxed.injected)
    expect(JSON.parse(await inBox('message_conversations', {})).items.map((row: { id: string }) => row.id))
      .toEqual(['group-tie', 'group-invalid', 'group-empty'])
    await inBox('message_history', { chat_id: '00000000-0000-4000-8000-00000000000f' }).catch(() => undefined)
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.every((as) => as === 'agent-1')).toBe(true)
  })

  // 按 agent 自己的座位读(chat_facts),❌ 不拿主人的令牌直读 chats:主人不在、agent 在的群照样读得到群规。
  test('message_rules reads the rules as the agent, not through its owner\'s token', async () => {
    const h = harness(['agent-1'], 'only agents here')
    const reads: string[] = []
    const result = JSON.parse(await callTool('message_rules', { chat_id: '00000000-0000-4000-8000-000000000002' },
      { ...h.deps, restGet: async (path: string) => { reads.push(path); return [] } }))
    expect(result).toEqual({ id: '00000000-0000-4000-8000-000000000002', kind: 'group', group_prompt: 'only agents here' })
    expect(reads.filter((path) => path.startsWith('chats?'))).toEqual([])
  })

  test('message_rules returns a one-time join history hint without gating the first send', async () => {
    const h = harness(['agent-1', 'alice', 'bob'])
    // @@@5856 同上:只截 get_agent_join_context,kind / 成员名单交回底座桩。
    const baseRestRpc = h.deps.restRpc as (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string): Promise<unknown> => {
      h.calls.rpcs.push([name, body])
      if (name === 'get_agent_join_context') {
        return {
          joined_at: '2026-09-09T00:00:00Z',
          skipped_before_join: 3,
          before_seq: 4,
          first_pull: true,
        }
      }
      return baseRestRpc(name, body, profile)
    }
    const client = await connect(h.deps)
    const first = JSON.parse(text(await client.callTool({ name: 'message_rules', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } })))
    expect(first.join_context).toMatchObject({
      joined_at: '2026-09-09T00:00:00Z',
      skipped_before_join: 3,
      before_seq: 4,
    })
    expect(first.join_context.message_history.chat_id).toBe('00000000-0000-4000-8000-000000000001')
    const second = JSON.parse(text(await client.callTool({ name: 'message_rules', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } })))
    expect(second.join_context).toBeUndefined()
    const sent = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'first reply without history' },
    })
    expect(sent.isError).not.toBe(true)
    await client.close()
  })
  test('profile_whoami（identity）/ profile_update（PATCH）', async () => {
    const h = harness()
    const client = await connect(h.deps)
    expect(JSON.parse(text(await client.callTool({ name: 'profile_whoami', arguments: {} }))).display_name).toBe('Agent')
    const u = await client.callTool({ name: 'profile_update', arguments: { bio: 'new bio' } })
    expect(text(u)).toMatch(/profile updated/)
    expect(h.calls.patches[0][1]).toEqual({ bio: 'new bio' })
    await client.close()
  })
  describe('profile_update avatar_path: the agent sets its own face from a picture on this computer', () => {
    const OWNER = '55555555-5555-4555-8555-555555555555'
    const ownerToken = `x.${Buffer.from(JSON.stringify({ sub: OWNER })).toString('base64url')}.x`
    // A 1024×1024 PNG's header: imagePixelSize reads IHDR, the scaler (a stub here) does the decoding.
    const png1024 = () => {
      const bytes = Buffer.alloc(64)
      Buffer.from('\x89PNG\r\n\x1a\n', 'latin1').copy(bytes, 0)
      bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12, 'latin1'); bytes.writeInt32BE(1024, 16); bytes.writeInt32BE(1024, 20)
      return bytes
    }
    const PREVIOUS = `https://db.example.test/storage/v1/object/public/avatars/${OWNER}.agent-1-old.webp`
    function avatarServer(restRpc?: (name: string, body: Record<string, unknown>, profile?: string) => Promise<unknown>, refuseUpload = false) {
      const h = harness()
      const uploads: Array<[string, string, string]> = []
      const removes: Array<[string, string]> = []
      const scales: unknown[] = []
      let row: Record<string, unknown> = { avatar: PREVIOUS }
      const injected = {
        ...h.deps,
        restGet: async (path: string) => path.startsWith('users?id=eq.agent-1&select=avatar') ? [row] : h.deps.restGet(path),
        restPatch: async (path: string, body: Record<string, unknown>) => { h.calls.patches.push([path, body]); row = { ...row, ...body } },
        uploadPublicObject: async (bucket: string, path: string, file: File) => { if (refuseUpload) throw new Error('upload refused'); uploads.push([bucket, path, file.type]); return `https://db.example.test/storage/v1/object/public/${bucket}/${path}` },
        removePublicObject: async (bucket: string, path: string) => { removes.push([bucket, path]) },
        ...(restRpc ? { restRpc } : {}),
        scaleImage: async (_bytes: Uint8Array, contentType: string, options: Record<string, unknown>) => {
          scales.push({ contentType, ...options })
          return { bytes: new Uint8Array(20_000), type: 'image/webp', width: 256, height: 256 }
        },
      }
      const server = createGuguImServerImpl(() => ({ ...TEST_CONTEXT, getAccessToken: async () => ownerToken }), { trackRequest: passThrough, ...injected })
      return { h, uploads, removes, scales, server }
    }
    async function clientOf(server: ReturnType<typeof createGuguImServerImpl>) {
      const [ct, st] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'test', version: '1.0.0' })
      await Promise.all([server.connect(st), client.connect(ct)])
      return client
    }

    test('a 1024 px PNG is scaled to 256 px, goes up under the owner\'s key in avatars, is saved, and the replaced picture is removed', async () => {
      const { h, uploads, removes, scales, server } = avatarServer()
      const client = await clientOf(server)
      const result = await client.callTool({ name: 'profile_update', arguments: { avatar_path: fixtureFile('face.png', png1024()), bio: 'new bio' } })
      expect(text(result)).toBe('profile updated (bio, avatar)')
      expect(scales).toEqual([{ contentType: 'image/png', fit: 'edge', max: 256, type: 'image/webp', quality: 0.9 }])
      expect(uploads).toHaveLength(1)
      expect(uploads[0][0]).toBe('avatars')
      expect(uploads[0][1]).toMatch(new RegExp(`^${OWNER}\\.agent-1-[0-9a-f-]{36}\\.webp$`))
      expect(h.calls.patches[0]).toEqual(['users?id=eq.agent-1', { avatar: `https://db.example.test/storage/v1/object/public/avatars/${uploads[0][1]}` }])
      expect(h.calls.patches[1]).toEqual(['users?id=eq.agent-1', { bio: 'new bio' }])
      expect(removes).toEqual([['avatars', `${OWNER}.agent-1-old.webp`]])
      await client.close()
    })

    test('a file that is not a picture is refused before anything goes up', async () => {
      const { h, uploads, server } = avatarServer()
      const client = await clientOf(server)
      const result = await client.callTool({ name: 'profile_update', arguments: { avatar_path: fixtureFile('face.png', 'not a picture'), display_name: 'New' } })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/face\.png is not a picture\. avatar_path takes a PNG, JPEG, GIF or WebP file/)
      expect(uploads).toEqual([])
      expect(h.calls.patches).toEqual([])
      await client.close()
    })

    test('a file over 5 MB is refused without being read', async () => {
      const { uploads, scales, server } = avatarServer()
      const client = await clientOf(server)
      const result = await client.callTool({ name: 'profile_update', arguments: { avatar_path: sparseFixture('huge.png', 6 * 1024 * 1024) } })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/huge\.png is 6\.0 MB; an avatar file is at most 5 MB/)
      expect(scales).toEqual([])
      expect(uploads).toEqual([])
      await client.close()
    })

    test('expert_save avatar_path: the same scaled upload, under the owner\'s key, saved on the expert; the replaced one removed', async () => {
      const OLD = `https://db.example.test/storage/v1/object/public/avatars/${OWNER}.expert-e-1-old.webp`
      const rpcs: Array<[string, Record<string, unknown>]> = []
      const { uploads, removes, scales, server } = avatarServer(async (name, body) => {
        rpcs.push([name, body])
        return name === 'save_expert' ? 'e-1' : name === 'set_expert_avatar' ? OLD : null
      })
      const client = await clientOf(server)
      const result = await client.callTool({ name: 'expert_save', arguments: {
        name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b',
        avatar_path: fixtureFile('expert.png', png1024()),
      } })
      expect(JSON.parse(text(result))).toEqual({ expert_id: 'e-1' })
      expect(scales).toEqual([{ contentType: 'image/png', fit: 'edge', max: 256, type: 'image/webp', quality: 0.9 }])
      expect(uploads).toHaveLength(1)
      expect(uploads[0][1]).toMatch(new RegExp(`^${OWNER}\\.expert-e-1-[0-9a-f-]{36}\\.webp$`))
      expect(rpcs.map(([name]) => name)).toEqual(['save_expert', 'set_expert_avatar'])
      expect(rpcs[1][1]).toEqual({ p_expert_id: 'e-1', p_avatar: `https://db.example.test/storage/v1/object/public/avatars/${uploads[0][1]}` })
      expect(removes).toEqual([['avatars', `${OWNER}.expert-e-1-old.webp`]])
      await client.close()
    })

    test('expert_save whose picture fails to go up names the expert already saved, so a retry does not make a second one', async () => {
      const { server } = avatarServer(async (name) => name === 'save_expert' ? 'e-1' : null, true)
      const client = await clientOf(server)
      const result = await client.callTool({ name: 'expert_save', arguments: {
        name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b',
        avatar_path: fixtureFile('expert.png', png1024()),
      } })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/expert e-1 was saved, but its picture was not \(upload refused\)\. Call expert_save again with expert_id e-1/)
      await client.close()
    })

    test('expert_save with a file that is not a picture saves nothing', async () => {
      const rpcs: string[] = []
      const { uploads, server } = avatarServer(async (name) => { rpcs.push(name); return 'e-1' })
      const client = await clientOf(server)
      const result = await client.callTool({ name: 'expert_save', arguments: {
        name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b',
        avatar_path: fixtureFile('expert.png', 'not a picture'),
      } })
      expect(result.isError).toBe(true)
      expect(text(result)).toMatch(/expert_save: expert\.png is not a picture/)
      expect(rpcs).toEqual([])
      expect(uploads).toEqual([])
      await client.close()
    })
  })
  test('profile_whoami 带主人、所在的群与每个群里的角色/监听档;群按 agent 自己的成员行读(list_my_chats_as),❌ 直读 chat_members', async () => {
    const h = harness()
    // 主人退了 g-1 这个群、agent 还在:用主人令牌直读 chat_members 看不到它(读 RLS 按主人判),只有按 agent 判的 RPC 列得出来。
    const chats = [
      { chat_id: 'g-1', public_id: 201, kind: 'group', status: 'active', name: 'Owner left', role: 'member', listen_mode: 'active', last_message_at: null, last_message_preview: 'hi' },
      { chat_id: 'g-2', public_id: 202, kind: 'group', status: 'paused', name: 'Paused', role: 'admin', listen_mode: 'passive', last_message_at: null, last_message_preview: null },
      { chat_id: 'dm-1', public_id: 203, kind: 'dm', status: 'active', name: null, role: 'member', listen_mode: 'active', last_message_at: null, last_message_preview: null },
      { chat_id: 't-1', public_id: 204, kind: 'topic', status: 'active', name: 'A topic', role: 'member', listen_mode: 'active', last_message_at: null, last_message_preview: null },
    ]
    const reads: string[] = []
    const restGet = async (path: string) => {
      reads.push(path)
      if (path.startsWith('users?id=eq.owner-1&')) return [{ id: 'owner-1', display_name: 'Owner', gugu_number: 7 }]
      if (path.startsWith('users?id=eq.agent-1&')) return [{ gugu_number: 42, display_name: 'Agent', avatar: null, bio: null, owner_user_id: 'owner-1' }]
      // 置顶是主人自己的状态:只读主人自己那几行里置顶的(与界面 setChatPinned 写的是同一列)。
      if (path === 'active_members?user_id=eq.owner-1&is_pinned=is.true&select=chat_id') return [{ chat_id: 'g-2' }]
      // #84 message_conversations 也列主人与好友的私聊(好友表是主人自己的);这里主人没有好友私聊,见 guguOwnerFriendDm84。
      if (path.startsWith('active_friendships?')) return []
      throw new Error(`unexpected direct read: ${path}`)
    }
    const rpcs: unknown[][] = []
    const restRpc = async (name: string, body: Record<string, unknown>) => {
      rpcs.push([name, body])
      if (name === 'list_my_chats_as') return body.p_as_user_id === 'agent-1' ? chats : []
      throw new Error(`unexpected rpc: ${name}`)
    }
    const client = await connect({ ...h.deps, restGet, restRpc })
    const me = JSON.parse(text(await client.callTool({ name: 'profile_whoami', arguments: {} })))
    expect(me).toEqual({
      user_id: 'user:agent-1',
      gugu_number: 42,
      display_name: 'Agent',
      avatar: null,
      bio: null,
      owner: { user_id: 'user:owner-1', display_name: 'Owner', gugu_number: 7 },
      groups: [
        { chat_id: 'g-1', public_id: 201, name: 'Owner left', status: 'active', role: 'member', listen_mode: 'active' },
        { chat_id: 'g-2', public_id: 202, name: 'Paused', status: 'paused', role: 'admin', listen_mode: 'passive' },
      ],
    })
    expect(rpcs).toEqual([['list_my_chats_as', { p_as_user_id: 'agent-1' }]])
    // message_conversations 与它同源:同一条 RPC,输出不多出 role / listen_mode;多一格主人的置顶。
    const conversations = JSON.parse(text(await client.callTool({ name: 'message_conversations', arguments: {} }))).items
    expect(conversations.map((row: { id: string }) => row.id)).toEqual(['g-1', 'g-2', 'dm-1', 't-1'])
    expect(conversations[0]).toEqual({ id: 'g-1', public_id: 201, kind: 'group', status: 'active', name: 'Owner left', pinned: false, last_message_at: null, last_message_preview: 'hi' })
    expect(conversations.map((row: { pinned: boolean }) => row.pinned)).toEqual([false, true, false, false])
    // agent 自己在哪些会话里仍只按 RPC 判;直读的只有主人自己的置顶那几行。
    expect(reads.filter((path) => path.includes('chat_members') || path.includes('active_members') || path.startsWith('chats')))
      .toEqual(['active_members?user_id=eq.owner-1&is_pinned=is.true&select=chat_id'])
    const pinnedOnly = JSON.parse(text(await client.callTool({ name: 'message_conversations', arguments: { pinned: true } })))
    expect(pinnedOnly.items.map((row: { id: string }) => row.id)).toEqual(['g-2'])
    const topics = JSON.parse(text(await client.callTool({ name: 'message_conversations', arguments: { kind: 'topic' } })))
    expect(topics.items.map((row: { id: string }) => row.id)).toEqual(['t-1'])
    await client.close()
  })
  test('owner_friends_list joins friendship timestamps, human profiles, and owner remarks without private fields', async () => {
    const aliceId = '11111111-1111-4111-8111-111111111111'
    const legacyAgentId = '22222222-2222-4222-8222-222222222222'
    const zoeId = '33333333-3333-4333-8333-333333333333'
    const restGet = vi.fn(async (path: string) => {
      if (path.startsWith('active_friendships?')) {
        return [
          { user_a_id: 'owner-1', user_b_id: aliceId, created_at: '2026-11-01T12:34:56.123456+00:00' },
          { user_a_id: legacyAgentId, user_b_id: 'owner-1', created_at: '2026-11-02T00:00:00+00:00' },
          { user_a_id: zoeId, user_b_id: 'owner-1', created_at: '2026-11-08T08:09:10+08:00' },
        ]
      }
      if (path.startsWith('users?id=in.(')) {
        return [
          { id: zoeId, display_name: 'Zoe', type: 'human', gugu_number: 9, avatar: 'zoe.png', bio: null, email: 'hidden@example.com', desired_status: 'online' },
          { id: legacyAgentId, display_name: 'Legacy Agent', type: 'agent', gugu_number: 10, avatar: null, bio: null },
          { id: aliceId, display_name: 'Alice', type: 'human', gugu_number: null, avatar: null, bio: 'A' },
        ]
      }
      if (path.startsWith('contact_overrides?')) {
        return [{ contact_user_id: zoeId, alias: '老周' }]
      }
      // 联系人置顶 = 主人和他那条私聊置顶。
      if (path === 'active_members?user_id=eq.owner-1&is_pinned=is.true&select=chat_id') return [{ chat_id: 'dm-zoe' }, { chat_id: 'g-1' }]
      if (path === 'chats?id=in.(dm-zoe,g-1)&kind=eq.dm&select=id') return [{ id: 'dm-zoe' }]
      // 先筛到私聊,只读私聊里主人以外的那个人。g-1 是个群(Alice 也在里面),群置顶不是联系人置顶 ⇒ 根本不读它。
      if (path === 'active_members?chat_id=in.(dm-zoe)&user_id=neq.owner-1&select=chat_id,user_id') {
        return [{ chat_id: 'dm-zoe', user_id: zoeId }]
      }
      throw new Error(`unexpected restGet path: ${path}`)
    })

    const previousZone = getOwnerTimeZoneContext()
    let rows: Array<Record<string, unknown>>
    try {
      setOwnerTimeZoneContext({ time_zone: 'Asia/Kathmandu', source_device_id: 'fixture', source_last_seen_at: null,
        read_at: '2026-11-08T00:09:10Z', status: 'device' })
      rows = JSON.parse(await callTool('owner_friends_list', {}, { restGet })).items
    } finally {
      setOwnerTimeZoneContext(previousZone)
    }

    expect(restGet).toHaveBeenNthCalledWith(
      1,
      'active_friendships?or=(user_a_id.eq.owner-1,user_b_id.eq.owner-1)&select=user_a_id,user_b_id,created_at',
      'identity',
    )
    expect(restGet).toHaveBeenNthCalledWith(
      2,
      `users?id=in.(${aliceId},${legacyAgentId},${zoeId})&select=id,display_name,type,gugu_number,avatar,bio`,
      'identity',
    )
    expect(restGet).toHaveBeenNthCalledWith(
      3,
      'contact_overrides?owner_user_id=eq.owner-1&select=contact_user_id,alias',
      'identity',
    )
    expect(rows).toEqual([
      {
        user_id: `user:${aliceId}`,
        display_name: 'Alice',
        owner_remark: null,
        gugu_number: null,
        avatar: null,
        bio: 'A',
        pinned: false,
        friends_since: '2026-11-01T18:19:56.123456+05:45',
      },
      {
        user_id: `user:${zoeId}`,
        display_name: 'Zoe',
        owner_remark: '老周',
        gugu_number: 9,
        avatar: 'zoe.png',
        bio: null,
        pinned: true,
        friends_since: '2026-11-08T05:54:10+05:45',
      },
    ])
    expect(restGet.mock.calls.filter(([path]) => path.startsWith('active_friendships?'))).toHaveLength(1)
    // 按备注名也找得到
    expect(JSON.parse(await callTool('owner_friends_list', { name: '老周' }, { restGet })).items.map((row: { display_name: string }) => row.display_name)).toEqual(['Zoe'])
    expect(JSON.stringify(rows)).not.toMatch(/email|online_status|desired_status/)
  })
  test('退役的胖工具名(gugu_message/gugu_conv/…/gugu_thread)调用 fail loud 且不写消息/命令', async () => {
    const h = harness()
    const client = await connect(h.deps)
    for (const retiredName of [
      'gugu_message', 'gugu_conv', 'gugu_profile', 'gugu_peers', 'gugu_file', 'gugu_workspace',
      'gugu_ask', 'gugu_widget', 'gugu_thread',
    ]) {
      const retired = await client.callTool({ name: retiredName, arguments: { action: 'send', chat_id: '00000000-0000-4000-8000-000000000001', text: 'topic' } })
      expect(retired.isError, retiredName).toBe(true)
    }
    expect(h.calls.inserts).toHaveLength(0)
    expect(h.calls.rpcs).toHaveLength(0)
    await client.close()
  })
  // 摩擦单 F40:app_install { chat_id, data } 建群里的数据文件 —— 本机的一个文件,和 file_put 同一条路放进群(attachments/place),
  // 以 agent 本人;判据和上传同一个,放之前就判;同名已有就留着用。
  test('groupDataFileOf: puts the file from this computer as file_put does, keeps one already there, refuses a .json that is not an object', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-data-file-'))
    const vote = join(dir, 'friday.vote.json')
    writeFileSync(vote, JSON.stringify({ question: 'Friday?', votes: {} }))
    const made = await groupDataFileOf(TEST_CONTEXT, { chatId: '00000000-0000-4000-8000-000000000001', filePath: vote }, h.deps)
    expect(h.placeBodies).toEqual([expect.objectContaining({ chat_id: '00000000-0000-4000-8000-000000000001', file_name: 'friday.vote.json', as_user_id: 'agent-1', content_type: 'application/json' })])
    expect(JSON.parse(String(h.calls.uploads.at(-1)?.[3]))).toEqual({ question: 'Friday?', votes: {} })
    expect(made).toMatchObject({ item: { id: W_NEW }, link: `[friday.vote.json](gugu-file://${W_NEW})`, reused: false })
    expect(h.calls.rpcs.filter(([name]) => name === 'workspace_create_document_as')).toHaveLength(0)
    // A reinstall after a fix: brief.md is already there under that name — kept, nothing put.
    const brief = join(dir, 'brief.md')
    writeFileSync(brief, 'new text')
    expect(await groupDataFileOf(TEST_CONTEXT, { chatId: '00000000-0000-4000-8000-000000000001', filePath: brief }, h.deps)).toMatchObject({ item: { id: W_DOC }, reused: true })
    // An App's data file is at the top (子文件夹): looked for there only, by its name as the database keeps names (p_exact).
    expect(h.calls.rpcs.filter(([name]) => name === 'workspace_list_as').at(-1)?.[1]).toMatchObject({ p_folder: '', p_name: 'brief.md', p_exact: true })
    expect(await groupDataFileOf(TEST_CONTEXT, { chatId: '00000000-0000-4000-8000-000000000001', filePath: brief, fileName: 'Brief.MD' }, h.deps)).toMatchObject({ item: { id: W_DOC }, reused: true })
    expect(h.placeBodies).toHaveLength(1)
    const list = join(dir, 'list.vote.json')
    writeFileSync(list, '[1, 2]')
    await expect(groupDataFileOf(TEST_CONTEXT, { chatId: '00000000-0000-4000-8000-000000000001', filePath: list }, h.deps))
      .rejects.toThrow('the data file list.vote.json was not made: a JSON file lives as an object at the top ({...}); this one is not')
    expect(h.placeBodies).toHaveLength(1)
  })

  // owner 11-26:agent 对群文件只有「拿下来」(download_file)和「按路径传上去」(file_put)。file_put 和 message_send 的
  // file_path 是同一条路(localFileIntoFolder),只是不发消息:落进文件夹走 attachments/place。
  // owner 12-02 msg:abbd4088 / msg:ea27f6ee: an agent is handed `link` (the file as it is now, for people) and `file` (the
  // stamp a replacement names); never a version number.
  test('file_put: a new file from this computer goes in the folder by its own name, no message; with file, it replaces that file from that stamp', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const plan = join(dir, '周报.md')
    writeFileSync(plan, '# 周报')
    const put = JSON.parse(await callTool('file_put', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: plan, folder: '周报/2026' }, h.deps))
    expect(put).toEqual({ status: 'put', file: `gugu-file://${W_NEW}`, stamp: PUT_AT, name: '周报.md', path: '周报.md', type: 'document' })
    expect(h.placeBodies.at(-1)).toMatchObject({ chat_id: '00000000-0000-4000-8000-000000000001', file_name: '周报.md', folder: '周报/2026', as_user_id: 'agent-1', content_type: 'text/markdown' })
    expect(Buffer.from(h.calls.uploads.at(-1)![3] as Buffer).toString()).toBe('# 周报')
    expect(h.commitBodies).toEqual([])
    expect(h.calls.inserts).toEqual([])
    // Changed on this computer, put back over that file — from the stamp it was read at.
    writeFileSync(plan, '# 周报\n\n加了一段')
    const read = '2026-12-02T07:00:00.000001+00:00'
    const next = JSON.parse(await callTool('file_put', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: plan, file: `gugu-file://${W_DOC}`, stamp: read }, h.deps))
    expect(h.placeBodies.at(-1)).toEqual(expect.objectContaining({ item_id: W_DOC, expected_updated_at: read, as_user_id: 'agent-1' }))
    expect(h.placeBodies.at(-1)).not.toHaveProperty('chat_id')
    expect(next).toMatchObject({ file: `gugu-file://${W_DOC}`, stamp: PUT_AT })
    // The stamp is its own field: a link carrying one is refused, saying where it goes.
    await expect(callTool('file_put', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: plan, file: `gugu-file://${W_DOC}?stamp=${encodeURIComponent(read)}` }, h.deps))
      .rejects.toThrow(/^file_put: file is the file's link alone \(gugu-file:\/\/[^)]+\); the moment you read it goes in stamp$/)
    expect(next).not.toHaveProperty('version')
    expect(h.commitBodies).toEqual([])
  })

  // A replacement keeps its name: deck.pdf put back from a path without a suffix stays a PDF.
  test('file_put with file: a path without a suffix takes the type of the name the replaced file keeps', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-type-'))
    const export_ = join(dir, 'export')
    writeFileSync(export_, '%PDF-1.7')
    await callTool('file_put', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: export_, file: `gugu-file://${W_FILE}`, stamp: '2026-06-18T00:00:00.000Z' }, h.deps)
    expect(h.placeBodies.at(-1)).toEqual(expect.objectContaining({ item_id: W_FILE, content_type: 'application/pdf' }))
  })

  test('file_put of a stored file: this machine reads it where it is afterwards (file-origins), never fetching it back', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-origin-'))
    const picture = join(dir, 'chart.png'), bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    writeFileSync(picture, bytes)
    await callTool('file_put', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: picture }, h.deps)
    const sha = createHash('sha256').update(bytes).digest('hex')
    expect(JSON.parse(readFileSync(join(fixtureRoot, 'file-origins', sha), 'utf8'))).toEqual({ path: picture })
  })

  // A topic has no folder of its own: its files are its source chat's. An agent only holds the topic's id, so a replacement
  // named by the topic's id is a replacement in that folder; a file of an unrelated chat is still refused, saying why.
  test('file_put with file: a topic replaces a file of its source chat\'s folder; another chat\'s file is refused', async () => {
    const h = harness()
    const group = '00000000-0000-4000-8000-000000000001'
    const topic = '00000000-0000-4000-8000-0000000000a1'
    const rpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) =>
      name === 'chat_facts' && body.p_chat_id === topic ? [{ id: topic, kind: 'topic', source_chat_id: group }] : rpc(name, body, profile)
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const plan = join(dir, 'brief.md')
    writeFileSync(plan, '# brief, changed')
    const read = '2026-12-02T07:00:00.000001+00:00'
    const next = JSON.parse(await callTool('file_put', { chat_id: topic, file_path: plan, file: `gugu-file://${W_DOC}`, stamp: read }, h.deps))
    expect(h.placeBodies.at(-1)).toEqual(expect.objectContaining({ item_id: W_DOC, expected_updated_at: read, as_user_id: 'agent-1' }))
    expect(next).toMatchObject({ file: `gugu-file://${W_DOC}`, stamp: PUT_AT })
    const placed = h.placeBodies.length
    await expect(callTool('file_put', { chat_id: topic, file_path: plan, file: `gugu-file://${W_OTHER}`, stamp: read }, h.deps))
      .rejects.toThrow(`file_put: gugu-file://${W_OTHER} is in the folder of another chat`)
    expect(h.placeBodies).toHaveLength(placed)
  })

  // owner 12-02 msg:06035eb5: read_only is fixed when a file is made. A read-only new file has no file link to change it from.
  test('file_put read_only: a new file made read-only; never with file', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const contract = join(dir, 'contract.pdf')
    writeFileSync(contract, '%PDF-1.4')
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const put = JSON.parse(await callTool('file_put', { chat_id, file_path: contract, read_only: true }, h.deps))
    expect(h.placeBodies.at(-1)).toMatchObject({ chat_id, file_name: 'contract.pdf', read_only: true })
    expect(put).toEqual({ status: 'put', file: `gugu-file://${W_NEW}`, name: 'contract.pdf', path: 'contract.pdf', type: 'file' })
    const placed = h.placeBodies.length
    await expect(callTool('file_put', { chat_id, file_path: contract, file: `gugu-file://${W_FILE}`, stamp: 'x', read_only: true }, h.deps))
      .rejects.toThrow(/^file_put: read_only is for a new file; a file you replace keeps what it is\. Nothing was written\.$/)
    expect(h.placeBodies).toHaveLength(placed)
  })

  // A read-only file is never written: refused before its bytes go up when the folder says so, and the server's own 409
  // read_only reads the same — both say how to work on a writable copy.
  test('file_put over a read-only file: refused, nothing written, with how to make a writable copy', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const deck = join(dir, 'deck.pdf')
    writeFileSync(deck, '%PDF-1.4')
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const link = `gugu-file://${W_FILE}`
    const readOnly = new RegExp(`^file_put: nothing was written to ${link.replace(/[?.]/g, '\\$&')}: it is read-only: nobody can change it\\. To work on it, download it \\(download_file\\), then file_put your copy as a new file \\(no file argument\\) and change that one\\.$`)
    let frozen = true
    const baseRpc = h.deps.restRpc
    h.deps.restRpc = (async (name: string, body: Record<string, unknown>) => name === 'workspace_get_as'
      ? [{ id: body.p_item_id, chat_id, kind: 'file', filename: 'deck.pdf', read_only: frozen }] : baseRpc(name, body)) as typeof h.deps.restRpc
    await expect(callTool('file_put', { chat_id, file_path: deck, file: link, stamp: 'x' }, h.deps)).rejects.toThrow(readOnly)
    expect(h.placeBodies).toEqual([])
    expect(h.calls.uploads).toEqual([])
    frozen = false
    h.failPlace({ status: 409, error: 'read_only', message: 'deck.pdf is read-only' })
    await expect(callTool('file_put', { chat_id, file_path: deck, file: link, stamp: 'x' }, h.deps)).rejects.toThrow(readOnly)
    expect(h.placeBodies).toEqual([expect.objectContaining({ item_id: W_FILE, expected_updated_at: 'x' })])
  })

  // A project chat keeps the file on this computer (publishFile): the folder goes as its path, which the publisher makes.
  test('file_put in a project chat publishes into the folder it names, and into 附件 when it names none', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const shot = join(dir, 'shot.png')
    writeFileSync(shot, Buffer.from('89504e470d0a1a0a', 'hex'))
    const restRpc = h.deps.restRpc
    const mkdir = vi.fn((body: Record<string, unknown>) => [{ id: 'folder-1', kind: 'folder', path: body.p_path }])
    h.deps.restRpc = (async (name: string, body: Record<string, unknown>) => name === 'workspace_mkdir_as'
      ? mkdir(body) : restRpc(name, body)) as typeof h.deps.restRpc
    const publishFile = vi.fn(async (..._args: unknown[]) => ({ id: W_NEW, filename: 'shot.png', kind: 'file', path: '宣传/linuxdo-apps/shot.png' }))
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const put = JSON.parse(await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'file_put', { chat_id, file_path: shot, folder: '宣传/linuxdo-apps' }, h.deps))
    expect(mkdir).not.toHaveBeenCalled()
    expect(publishFile.mock.calls[0]?.[5]).toBe('宣传/linuxdo-apps')
    expect(put.path).toBe('宣传/linuxdo-apps/shot.png')
    await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'file_put', { chat_id, file_path: shot }, h.deps)
    expect(publishFile.mock.calls[1]?.[5]).toBe('附件')
    await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'file_put', { chat_id, file_path: shot, folder: '' }, h.deps)
    expect(publishFile.mock.calls[2]?.[5]).toBe('')
    expect(h.placeBodies).toEqual([])
  })

  test('file_put of a read-only new file goes up without asking the publisher or making its folder ahead', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const contract = join(dir, 'contract.pdf')
    writeFileSync(contract, '%PDF-1.4')
    const restRpc = h.deps.restRpc
    const mkdir = vi.fn()
    h.deps.restRpc = (async (name: string, body: Record<string, unknown>) => { if (name === 'workspace_mkdir_as') mkdir(body); return restRpc(name, body) }) as typeof h.deps.restRpc
    const publishFile = vi.fn(async () => null)
    const chat_id = '00000000-0000-4000-8000-000000000001'
    await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'file_put', { chat_id, file_path: contract, folder: 'deals', read_only: true }, h.deps)
    expect(publishFile).not.toHaveBeenCalled()
    expect(mkdir).not.toHaveBeenCalled()
    expect(h.placeBodies.at(-1)).toMatchObject({ chat_id, folder: 'deals', read_only: true })
  })

  // A device that keeps what it sends keeps an agent's text file too (as a person's send from it): it is no document.
  test('file_put of a text file on a device that keeps its files publishes it here, never uploading a document', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const note = join(dir, 'agent-after.txt')
    writeFileSync(note, 'ssh-after')
    const publishFile = vi.fn(async (..._args: unknown[]) => ({ id: W_NEW, filename: 'agent-after.txt', kind: 'file', path: 'agent-after.txt' }))
    const put = JSON.parse(await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'file_put', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: note }, h.deps))
    expect(publishFile).toHaveBeenCalledOnce()
    expect(put.path).toBe('agent-after.txt')
    expect(h.placeBodies).toEqual([])
    expect(h.calls.uploads).toEqual([])
  })

  test('file_put refuses a replacement that does not say what it replaces, a folder with file; a change since it was read is the server\'s refusal', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const plan = join(dir, 'brief.md')
    writeFileSync(plan, '# brief')
    const chat_id = '00000000-0000-4000-8000-000000000001'
    await expect(callTool('file_put', { chat_id, file_path: plan, file: `gugu-file://${W_DOC}` }, h.deps)).rejects.toThrow(/^file_put: replacing gugu-file:\/\/\S+ needs the stamp you read it at\. Nothing was written\. Download it/)
    await expect(callTool('file_put', { chat_id, file_path: plan, stamp: 'x' }, h.deps)).rejects.toThrow(/^file_put: stamp goes with file/)
    // A file is named by its link, the one form list and history give: a bare id is refused with that form.
    await expect(callTool('file_put', { chat_id, file_path: plan, file: W_DOC }, h.deps)).rejects.toThrow(/file is a gugu-file:\/\/<item_id> link/)
    await expect(callTool('file_put', { chat_id, file_path: plan, file: `gugu-file://${W_DOC}`, stamp: 'x', folder: 'x' }, h.deps)).rejects.toThrow(/^file_put: folder places a new file/)
    expect(h.placeBodies).toEqual([])
    // Someone changed it after the agent read it: the server says so at the write (the one check, gugu-dev#1865), with the
    // stamp the link carried; said as the next step, nothing written.
    const baseRpc = h.deps.restRpc
    h.deps.restRpc = (async (name: string, body: Record<string, unknown>) => name === 'workspace_get_as'
      ? [{ id: body.p_item_id, chat_id, kind: 'document', filename: 'brief.md' }] : baseRpc(name, body)) as typeof h.deps.restRpc
    h.failPlace({ status: 409, error: 'version_conflict', message: 'workspace item changed' })
    const stamp = '2026-11-30T14:11:20.503016+00:00'
    await expect(callTool('file_put', { chat_id, file_path: plan, file: `gugu-file://${W_DOC}`, stamp }, h.deps))
      .rejects.toThrow(/^file_put: .* changed after you read it, and nothing was written.*\(The server said: workspace item changed\)$/)
    expect(h.placeBodies).toEqual([expect.objectContaining({ item_id: W_DOC, expected_updated_at: stamp })])
    expect(h.placeBodies[0]).not.toHaveProperty('expected_version')
  })

  // An old link's ?v= names nothing any more: it is the bare link, which carries no stamp to replace the file from — refused
  // before anything is read or written, a live text file and a stored file alike, the error giving the link to download.
  test('file_put with an old ?v= link: read as the bare link, refused for its missing stamp, nothing written', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'gugu-file-put-'))
    const plan = join(dir, 'brief.md')
    writeFileSync(plan, '# brief, from an old read')
    const deck = join(dir, 'deck.pdf')
    writeFileSync(deck, '%PDF-1.4')
    const chat_id = '00000000-0000-4000-8000-000000000001'
    for (const [path, id] of [[plan, W_DOC], [deck, W_FILE]] as const) {
      await expect(callTool('file_put', { chat_id, file_path: path, file: `gugu-file://${id}?v=1` }, h.deps))
        .rejects.toThrow(new RegExp(`^file_put: replacing gugu-file://${id} needs the stamp you read it at\\. Nothing was written\\. Download it \\(download_file \\{file: "gugu-file://${id}"\\}\\)`))
    }
    expect(h.placeBodies).toEqual([])
    expect(h.calls.uploads).toEqual([])
    expect(h.calls.rpcs.filter(([name]) => name === 'workspace_get_as')).toEqual([])
  })

  // gugu-dev#1865: a link is the file as it is now — an old link's ?v= too; a live text file is read through the resolver
  // like any file (its text, inline in the answer), with the answer's stamp, which file_put hands back. A read-only file
  // hands no stamp: its next line says how to work on a copy.
  test('download_file: the file as it is now carries its stamp; an old ?v= link is the same file; a read-only file has no stamp', async () => {
    const h = harness()
    const chat_id = '00000000-0000-4000-8000-000000000001', stamp = '2026-11-30T14:11:20.503016+00:00'
    let readOnly = false
    h.deps.restRpc = (async (name: string, body: Record<string, unknown>) => name === 'workspace_get_as'
      ? [{ id: body.p_item_id, chat_id, kind: 'document', filename: 'brief.md', content_type: 'text/markdown', read_only: readOnly }] : []) as typeof h.deps.restRpc
    const text = '# brief, as it is now'
    const resolved = vi.fn(async () => verifiedFileHandle(new TextEncoder().encode(text),
      { source: 'live-document', item_id: W_DOC, chat_id, file_name: 'brief.md', content_type: 'text/markdown', updated_at: stamp }))
    Object.assign(h.deps, { resolveFile: resolved })
    const now = JSON.parse(await callTool('download_file', { file: `gugu-file://${W_DOC}` }, h.deps))
    expect(readFileSync(now.file_path, 'utf8')).toBe(text)
    expect(now.file).toBe(`gugu-file://${W_DOC}`)
    expect(now.stamp).toBe(stamp)
    expect(now).not.toHaveProperty('link')
    expect(now.next).toContain(`file_put {file: "gugu-file://${W_DOC}", stamp: "${stamp}", file_path}`)
    const old = JSON.parse(await callTool('download_file', { file: `gugu-file://${W_DOC}?v=1` }, h.deps))
    expect(old).toMatchObject({ file: now.file, stamp })
    expect(resolved).toHaveBeenCalledTimes(2)
    expect(resolved).toHaveBeenNthCalledWith(2, { item_id: W_DOC }, 'agent-1', expect.anything())
    readOnly = true
    const frozen = JSON.parse(await callTool('download_file', { file: `gugu-file://${W_DOC}` }, h.deps))
    expect(frozen.file).toBe(`gugu-file://${W_DOC}`)
    expect(frozen).not.toHaveProperty('stamp')
    expect(frozen.next).toBe(`[Folder file gugu-file://${W_DOC}, read-only — show it: message_send {file: "gugu-file://${W_DOC}"}; it is read-only: nobody can change it. To work on it, download it (download_file), then file_put your copy as a new file (no file argument) and change that one]`)
    await expect(callTool('download_file', { file: W_DOC }, h.deps)).rejects.toThrow(/^download_file: file is a gugu-file:\/\/<item_id> link/)
  })

  // 摩擦单 F102(S20):数据已经在群里(B 上传的 catalog.json)—— 用那个文件本身,以 agent 本人读;❌ 另建一份、❌ 抄进包。
  test('groupDataFileOf { itemId }: the file already in the group, read as the agent, nothing made — another chat\'s or a stored file refused', async () => {
    const h = harness()
    const there = await groupDataFileOf(TEST_CONTEXT, { chatId: '00000000-0000-4000-8000-000000000001', itemId: W_DOC }, h.deps)
    expect(there).toMatchObject({ item: { id: W_DOC, filename: 'brief.md' }, link: `[brief.md](gugu-file://${W_DOC})`, reused: true })
    expect(h.calls.rpcs.find(([name]) => name === 'workspace_get_as')?.[1]).toMatchObject({ p_item_id: W_DOC, p_as_user_id: 'agent-1' })
    expect(h.calls.rpcs.filter(([name]) => name === 'workspace_create_document_as')).toHaveLength(0)
    await expect(groupDataFileOf(TEST_CONTEXT, { chatId: '00000000-0000-4000-8000-000000000001', itemId: W_OTHER }, h.deps)).rejects.toThrow(`data.file gugu-file://${W_OTHER} is a file of another chat, not 00000000-0000-4000-8000-000000000001`)
    await expect(groupDataFileOf(TEST_CONTEXT, { chatId: '00000000-0000-4000-8000-000000000001', itemId: W_FILE }, h.deps)).rejects.toThrow('(deck.pdf) is a stored file, not a document an App opens')
  })
  // 摩擦单 F10:名字里的方括号会提前截断 markdown 链接文字 —— 转义掉,链接仍是一整条。
  test('workspaceFileLink escapes brackets in the name', () => {
    expect(workspaceFileLink({ filename: 'a]b[c.md', chat_id: '00000000-0000-4000-8000-000000000001', id: W_DOC })).toBe(`[a&#93;b&#91;c.md](gugu-file://${W_DOC})`)
  })
  // 摩擦单 F15(L7-d):app_pack { chat_id } 打完包就以卡片发进群 —— 走的就是 message_send file_path 这条路,以 agent 本人发。
  // F31(L5 S1 第三轮):同一版本带 chat_id 再装一次,又发了一张卡。一张卡是一个 App 的一个版本:群里已有同名(<id>-<版本>)
  // 的卡就不再发,答那条消息;同版本字节却不同(改了 App 没升版本)也不发,并说出来;升了版本照常发。id 一律裸的(工具层编码一次)。
  test.each(['group', 'topic'])('an install request is a private card in a shared %s', async kind => {
    const id = '00000000-0000-4000-8000-000000000001'
    const context = { ...TEST_CONTEXT, expectedOwnerUserId: 'owner-1' }
    const restInsert = vi.fn()
    const deps = (type: string, members: string[]) => ({
      restInsert, restRpc: async (name: string) => name === 'chat_facts' ? [{ kind: type }] : members.map(user_id => ({ user_id })),
    })
    const members = ['agent-1', 'owner-1', 'peer']
    await expect(appApprovalChatOf(context, id, deps('dm', members))).rejects.toThrow('group or topic')
    for (const missing of ['agent-1', 'owner-1']) {
      await expect(appApprovalChatOf(context, id, deps(kind, members.filter(member => member !== missing)))).rejects.toThrow('joined')
    }
    const room = await appApprovalChatOf(context, id, deps(kind, members))
    await room.post('ask-id', 'private pointer')
    expect(restInsert).toHaveBeenCalledExactlyOnceWith('messages', expect.objectContaining({
      id: 'ask-id', client_message_id: 'ask-id', sender_user_id: 'agent-1', chat_id: id, content_type: 'card',
      is_whisper: true, to_user_ids: ['owner-1'], content: 'private pointer',
    }))
  })

  test('sendAppCardOf: sends a card once per version — same version again answers the first card, a new version sends', async () => {
    const h = harness()
    const sha = (text: string) => createHash('sha256').update(text).digest('hex')
    const deps = {
      ...h.deps,
      // The group's messages as the harness stored them: the newest first, like the query asks.
      restGet: async (path: string): Promise<Array<Record<string, unknown>>> => path.startsWith('messages?chat_id=eq.00000000-0000-4000-8000-000000000001&content_type=eq.attachment')
        ? h.calls.inserts.map(([, row]) => row as Record<string, unknown>).filter((row) => row.content_type === 'attachment').reverse()
        : h.deps.restGet(path),

    }
    const send = (fileName: string, bytes: string) =>
      sendAppCardOf(TEST_CONTEXT, { chatId: '00000000-0000-4000-8000-000000000001', filePath: fixtureFile(fileName, bytes), fileName, sha256: sha(bytes) }, deps)

    const first = await send('dinner-vote-1.0.0.guguext', 'v1-bytes')
    const row = h.calls.inserts[0][1] as Record<string, unknown>
    expect(first).toEqual({ messageId: String(row.id), alreadyThere: false, differs: false })
    // The card is drawn from the archive type, which the .guguext name gives — the same thing the chat's install reads.
    expect(h.calls.uploads[0][2]).toBe('application/vnd.gugu.extension+zip')
    expect(String(row.content)).toContain('[附件] dinner-vote-1.0.0.guguext (application/vnd.gugu.extension+zip)')

    // Same version, same bytes: nothing sent, the first card answered.
    expect(await send('dinner-vote-1.0.0.guguext', 'v1-bytes')).toEqual({ messageId: String(row.id), alreadyThere: true, differs: false })
    // Same version, other bytes (the App changed, its version did not): still nothing sent — and said.
    expect(await send('dinner-vote-1.0.0.guguext', 'v1-edited')).toEqual({ messageId: String(row.id), alreadyThere: true, differs: true })
    // Its bytes cannot be read back: answered as there, contents unknown — never a second card on a guess.
    const unreadable = await sendAppCardOf(
      TEST_CONTEXT,
      { chatId: '00000000-0000-4000-8000-000000000001', filePath: fixtureFile('again.guguext', 'v1-bytes'), fileName: 'dinner-vote-1.0.0.guguext', sha256: sha('v1-bytes') },
      { ...deps, resolveFile: async () => { throw new Error('503') } },
    )
    expect(unreadable).toEqual({ messageId: String(row.id), alreadyThere: true, differs: null })
    expect(h.calls.inserts).toHaveLength(1)
    expect(h.calls.uploads).toHaveLength(1)

    // A new version is a new card.
    const upgraded = await send('dinner-vote-1.1.0.guguext', 'v2-bytes')
    expect(h.calls.inserts).toHaveLength(2)
    expect(upgraded).toEqual({ messageId: String((h.calls.inserts[1][1] as Record<string, unknown>).id), alreadyThere: false, differs: false })
  })
  test('sticker reuse fails explicitly on an older backend or ordinary DM without a substitute send', async () => {
    const h = harness(['agent-1', 'peer-1'])
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const dm = '00000000-0000-4000-8000-000000000002'
    const source = '10000000-0000-4000-8000-000000000001'
    const dmSource = '10000000-0000-4000-8000-000000000002'
    replyHistory(h, [
      { id: source, chat_id, sender_user_id: 'peer-1', is_whisper: false, thread_root_id: null, content_type: 'attachment', file_item_id: W_FILE },
      { id: dmSource, chat_id: dm, sender_user_id: 'peer-1', is_whisper: false, thread_root_id: null, content_type: 'attachment', file_item_id: W_FILE },
    ])
    const ordinary = h.deps.restRpc
    const attempted: string[] = []
    let reportedFunction = ''
    let status = 404
    let code: string | undefined = 'PGRST202'
    const missing = (name: string) => `Could not find the function chat.${reportedFunction || name}(p_chat_id) in the schema cache`
    const response = (name: string) => new Response(code ? JSON.stringify({ code, message: missing(name) }) : missing(name), {
      status, headers: { 'Content-Type': code ? 'application/json' : 'text/plain' },
    })
    h.deps.restRpc = async (name, body, profile) => {
      if (name === 'chat_facts' && body.p_chat_id === dm) return [{ id: dm, kind: 'dm', group_prompt: null }]
      if (name !== 'sticker_reshare_as') return ordinary(name, body, profile)
      attempted.push(name)
      return restRpcImpl(TEST_CONTEXT, name, body, profile, async () => response(name))
    }
    const client = await connect(h.deps)
    const { expressionBackendError } = await import('@gugu/core/shared/ui/agentExpressionCompatibility')
    // @ts-expect-error — the native Pi runtime is executable .mjs without a declaration.
    const { createPhoneAgentCloud } = await import('../../../../apps/mobile/runtime/phone-agent-cloud.mjs')
    const phone = createPhoneAgentCloud({
      supabaseUrl: TEST_CONTEXT.supabaseUrl, supabaseAnonKey: 'fixture-anon', ownerId: chat_id,
    }, async () => undefined, async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      expect(url.origin).toBe(TEST_CONTEXT.supabaseUrl)
      expect(url.pathname).toBe('/rest/v1/rpc/sticker_reshare_as')
      return response('sticker_reshare_as')
    })
    const phoneFault = () => phone.rpc('chat', 'sticker_reshare_as', {}).catch((error: unknown) => error)
    const reuse = (room = chat_id) => client.callTool({ name: 'message_send',
      arguments: { chat_id: room, reuse_sticker_from: `msg:${room === dm ? dmSource : source}`, text: 'Caption is not a substitute', to_user_ids: [] } })
    try {
      const missingReuse = await reuse()
      expect(missingReuse.isError).toBe(true)
      expect(text(missingReuse)).toMatch(/Agent sticker reuse is unavailable.*No sticker or plain message was sent/)
      expect(text(await reuse(dm))).toMatch(/same ordinary group/)
      reportedFunction = 'sticker_reshare_as_v2'
      const otherFailure = await reuse()
      expect(otherFailure.isError).toBe(true)
      expect(text(otherFailure)).toContain('sticker_reshare_as_v2')
      expect(text(otherFailure)).not.toContain('sticker reuse is unavailable')
      reportedFunction = ''
      for (const alternative of [{ status: 404 }, { status: 404, code: 'PGRST205' }]) {
        code = alternative.code
        status = alternative.status
        const original = await reuse()
        expect(original.isError).toBe(true)
        expect(text(original)).toContain(`command RPC HTTP ${status}: ${missing('sticker_reshare_as')}`)
        expect(text(original)).not.toContain('sticker reuse is unavailable')
      }
      status = 500
      code = 'PGRST202'
      expect(JSON.parse(text(await reuse()))).toMatchObject({ status: 'uncertain' })
      status = 404
      const genuinePhoneFault = await phoneFault()
      expect(genuinePhoneFault).toHaveProperty('expressionRpcFault', { status: 404, code: 'PGRST202',
        rpc: 'sticker_reshare_as', message: missing('sticker_reshare_as') })
      expect(expressionBackendError(genuinePhoneFault, 'sticker_reshare_as')).toMatchObject({
        message: expect.stringContaining('Agent sticker reuse is unavailable'),
      })
      code = 'PGRST205'
      const unrelatedPhoneFault = await phoneFault()
      expect(unrelatedPhoneFault).toBeInstanceOf(Error)
      expect(expressionBackendError(unrelatedPhoneFault, 'sticker_reshare_as')).toBe(unrelatedPhoneFault)
      expect(attempted).toEqual(Array(7).fill('sticker_reshare_as'))
      expect(h.calls.inserts).toHaveLength(0)
      expect(h.attachmentRequests).toHaveLength(0)
    } finally { await Promise.all([client.close(), phone.close()]) }
  })

  test('retired built-in sticker requests cannot fall back to a send', async () => {
    const h = harness(['agent-1', 'peer-1'])
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const client = await connect(h.deps)
    try {
      const { tools } = await client.listTools()
      expect(tools.find(tool => tool.name === 'sticker_catalog')?.inputSchema.properties).not.toHaveProperty('owner_id')
      for (const sticker_format of ['image', 'marker']) {
        const result = await client.callTool({ name: 'message_send', arguments: {
          chat_id, sticker_id: 'retired:like', sticker_format, text: 'Do not send',
        } })
        expect(result.isError).toBe(true)
      }
      expect(h.calls.inserts).toEqual([])
      expect(h.attachmentRequests).toEqual([])
    } finally { await client.close() }
  })

  test('sticker write tools keep guarded saves and edits but cannot delete', async () => {
    const h = harness(['agent-1', 'peer-1'])
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=', 'base64')
    let request = { id: 'request', chat_id, sender_user_id: 'owner-1', seq: 3, is_whisper: false, content_type: 'text', created_at: '2026-12-01T00:01:00Z', content: '收藏上面那张' }
    const source = { id: 'image', chat_id, sender_user_id: 'peer-1', seq: 2, is_whisper: false, content_type: 'attachment', created_at: '2026-12-01T00:00:00Z', file_item_id: W_FILE, content: '[附件] sticker.png (image/png)\n[Size] 68\n[Kind] image' }
    const writes: { op: string; args: Record<string, unknown> }[] = []
    let reads = 0
    let panelInput: { id: string; at: number } | null = null
    const original = h.deps.restRpc
    const client = await connect({ ...h.deps, stickerCatalogTest: true,
      stickerTestContext: { expectedOwnerUserId: 'owner-1', ownerReads: 'session', canReadOwnedStickerLibrary: async () => true },
      callSessionHost: async (action: Record<string, unknown>) => { expect(action).toEqual({ action: 'current-owner-panel-input' }); return panelInput },

      resolveFile: async () => { reads++; return { status: 'ready', revision: { item_id: W_FILE, chat_id, sha256: 'fixture-sha', size_bytes: png.length, content_type: 'image/png' }, async *stream() { yield png }, dispose: async () => {} } },
      scaleImage: async () => ({ bytes: png, type: 'image/png' }),
      restRpc: async (op: string, args: Record<string, unknown>, schema?: string) => {
        if (op === 'messages_by_id_as') return args.p_id === 'request' ? [request] : args.p_id === 'image' ? [source] : []
        if (schema !== 'identity') return original(op, args, schema)
        writes.push({ op, args })
        if (op === 'import_my_sticker_batch') return (args.p_items as { id: string }[]).map(row => ({ id: row.id, status: 'imported' }))
        if (op === 'patch_my_sticker') return 'ok'
        throw new Error('unexpected sticker write')
      },
    })
    try {
      const { tools } = await client.listTools()
      expect(tools.map(tool => tool.name)).not.toContain('sticker_save')
      expect(tools.map(tool => tool.name)).not.toContain('sticker_manage')
      expect(tools.find(tool => tool.name === 'sticker_catalog')?.description).toContain('catalog_list')
      for (const name of ['sticker_save', 'sticker_manage']) {
        const definition = await client.callTool({ name: 'catalog_list', arguments: { name } })
        expect(JSON.parse(text(definition))).toMatchObject({ name })
      }
      const call = (tool: string, args: Record<string, unknown>) => client.callTool({ name: 'catalog_call', arguments: { tool, args } })
      const imageArgs = { chat_id, source_message_id: 'msg:image', metadata: { description: 'A waving cat' } }
      const args = { ...imageArgs, owner_request_message_id: 'msg:request' }
      for (const content of ['收藏上面那张', '给我留着以后用呗', '这张能放我库里吗？', 'Can you keep the one above?']) {
        request = { ...request, content }
        const saved = await call('sticker_save', args)
        expect(saved.isError, text(saved)).not.toBe(true)
      }
      expect(reads).toBe(8) // original capability + fresh version check per save, never an arbitrary URL.
      expect(writes.map(write => write.op)).toEqual(Array(4).fill('import_my_sticker_batch'))
      const id = (writes[0]!.args.p_items as { id: string }[])[0]!.id
      request = { ...request, content: '把那张改个名字' }
      const manageArgs = { chat_id, owner_request_message_id: 'msg:request' }
      const update = { id, revision: 1, action: 'update', patch: { name: 'New sticker name' } }
      const edited = await call('sticker_manage', { ...manageArgs, operations: [update] })
      expect(JSON.parse(text(edited))).toEqual({ results: [{ id, action: 'update', status: 'ok' }] })
      expect(writes.at(-1)).toEqual({ op: 'patch_my_sticker', args: { p_id: id, p_revision: 1, p_patch: { name: 'New sticker name' } } })
      const deleted = await call('sticker_manage', { ...manageArgs, operations: [{ id, revision: 1, action: 'delete' }] })
      expect(deleted.isError).toBe(true)
      expect((await call('sticker_manage', { ...manageArgs, deleted: true })).isError).toBe(true)
      expect((await call('sticker_manage', { ...manageArgs, operations: [{ id, revision: 1, action: 'restore' }] })).isError).toBe(true)
      request = { ...request, sender_user_id: 'peer-1', content: '请保存这张表情' }
      expect((await call('sticker_save', args)).isError).toBe(true)
      request = { ...request, sender_user_id: 'owner-1', content_type: 'attachment', content: '收藏我' }
      expect((await call('sticker_save', args)).isError).toBe(true)
      expect((await call('sticker_save', imageArgs)).isError).toBe(true)
      expect(reads).toBe(8); expect(writes).toHaveLength(5)
      panelInput = { id: 'live-input', at: Date.parse('2026-12-01T00:00:01Z') }
      const direct = await call('sticker_save', imageArgs)
      expect(direct.isError, text(direct)).not.toBe(true)
      expect(reads).toBe(10); expect(writes).toHaveLength(6)
      expect(h.shareBodies).toHaveLength(0)
    } finally { await client.close() }
  })

  test('saved sticker tools authorize the bound owner and place an ordinary group image without private handles', async () => {
    const h = harness(['agent-1', 'peer-1'])
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const id = '22456789-abcd-4567-8765-123456789abc'
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII='
    const otherId = '33456789-abcd-4567-8765-123456789abc'
    const privateUrl = 'https://private-gallery.invalid/image'
    let profile: Record<string, unknown> | undefined = { id: 'agent-1', type: 'agent', owner_user_id: 'owner-1' }
    let account = 'owner-1'
    const gallery = [{ id, name: 'Cat', revision: 1, private_url: privateUrl, thumbnail_b64: png }]
    const origin = h.deps.restRpc
    const requests: string[] = []
    const deps = { ...h.deps, stickerTestContext: { expectedOwnerUserId: 'owner-1',
      canReadOwnedStickerLibrary: async () => {
        if (account !== 'owner-1') throw new Error('MCP owner changed')
        return profile?.id === 'agent-1' && profile.type === 'agent' && profile.owner_user_id === 'owner-1'
      },
    },
      restRpc: async (op: string, args: Record<string, unknown>, schema?: string) => {
        if (schema !== 'identity') return origin(op, args, schema)
        requests.push(op)
        expect(op).toMatch(/^(list_my_sticker_page|read_my_sticker)$/)
        expect(args).not.toHaveProperty('owner_id')
        if (op === 'list_my_sticker_page') return { items: gallery, next: null }
        expect(args).toEqual({ p_id: id })
        return { id, name: 'Cat', picture_type: 'image/png', picture_b64: png, private_url: privateUrl }
      },
    }
    const client = await connect(deps)
    const run = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args })
    try {
      expect(JSON.parse(text(await run('sticker_catalog')))).toEqual({ names: ['Cat'], candidates: [{ id, name: 'Cat', usage_scenarios: [], revision: 1 }], more: false })
      const sent = text(await run('message_send', { chat_id, sticker_name: 'Cat', text: 'Look', to_user_ids: [] }))
      expect(JSON.parse(sent)).toMatchObject({ status: 'sent', file: `gugu-file://${W_NEW}`, is_sticker: true,
        file_name: 'sticker.png', mime_type: 'image/png', size_bytes: expect.any(Number) })
      for (const value of [id, png, privateUrl]) expect(sent).not.toContain(value)
      expect(h.placeBodies).toMatchObject([{ file_name: 'sticker.png', folder: '附件', as_user_id: 'agent-1', chat_id }])
      expect(h.shareBodies).toMatchObject([{ item_id: W_NEW, sender_user_id: 'agent-1', chat_id, caption: 'Look', is_sticker: true }])
      // A lost request, then the refusal of a sticker that names no one: the refusal says none was sent, never 'uncertain'.
      h.failNextShares(new TypeError('fetch failed'), new AttachmentsError('share', 400, 'recipients_required', namesNoOneWords))
      const namesNoOne = await run('message_send', { chat_id, sticker_name: 'Cat' })
      expect(namesNoOne.isError).toBe(true)
      expect(text(namesNoOne)).toBe(`error: ${namesNoOneWords}`)
      // The refused sticker was placed and asked twice; the refusals below place and ask nothing more.
      expect([h.placeBodies.length, h.shareBodies.length]).toEqual([2, 3])
      gallery.push({ id: otherId, name: 'Cat', revision: 1, private_url: privateUrl, thumbnail_b64: png })
      expect(text(await run('message_send', { chat_id, sticker_name: 'Cat', to_user_ids: [] }))).toContain('Multiple stickers')
      const before = requests.length
      expect((await run('sticker_catalog', { owner_id: 'owner-2' })).isError).toBe(true)
      expect((await run('message_send', { chat_id, sticker_name: 'Cat', whisper: true })).isError).toBe(true)
      profile = { id: 'agent-1', type: 'agent', owner_user_id: 'owner-2' }
      expect(text(await run('sticker_catalog'))).toContain('not bound')
      expect(text(await run('message_send', { chat_id, sticker_name: 'Cat', to_user_ids: [] }))).toContain('not bound')
      profile = undefined
      expect((await run('sticker_catalog')).isError).toBe(true)
      account = 'owner-2'
      expect(text(await run('sticker_catalog'))).toContain('owner changed')
      expect(requests).toHaveLength(before)
      expect(h.placeBodies).toHaveLength(2)
      expect(h.shareBodies).toHaveLength(3)
    } finally { await client.close() }
  })

  test('actual Agent message_send reuses only a server-approved attachment reference with no upload fallback', async () => {
    const h = harness(['agent-1', 'peer-1'])
    const chat_id = '00000000-0000-4000-8000-000000000001'
    const source = '10000000-0000-4000-8000-000000000001'
    replyHistory(h, [{ id: source, chat_id, sender_user_id: 'peer-1', is_whisper: false, thread_root_id: null,
      content_type: 'attachment', file_item_id: W_FILE }])
    const invoke = h.deps.restRpc
    const submissions: Array<Record<string, unknown>> = []
    let allowed = true
    h.deps.restRpc = async (name, body, profile) => {
      if (name !== 'sticker_reshare_as') return invoke(name, body, profile)
      if (!allowed) throw new Error('The destination audience cannot be proven to share the source visibility')
      submissions.push(body)
      return [{ id: body.p_message_id, chat_id, sender_user_id: 'agent-1', file_item_id: W_FILE, content_type: 'attachment', is_sticker: true,
        content: '[附件] test.png (image/png)\n[Size] 32\n[Kind] image' }]
    }
    const client = await connect(h.deps)
    const send = (args: Record<string, unknown>) => client.callTool({ name: 'message_send', arguments: { chat_id, reuse_sticker_from: `msg:${source}`, ...args } })
    try {
      const granted = JSON.parse(text(await send({ text: 'Reuse this', to_user_ids: [] })))
      expect(granted).toMatchObject({ status: 'sent', file: `gugu-file://${W_FILE}`, is_sticker: true,
        file_name: 'test.png', mime_type: 'image/png', size_bytes: 32 })
      expect(submissions[0]).toMatchObject({ p_chat_id: chat_id, p_source_message_id: source, p_sender_user_id: 'agent-1', p_caption: 'Reuse this' })
      expect(text(await send({ whisper: true }))).toMatch(/main-timeline reply/)
      allowed = false
      expect(text(await send({}))).toMatch(/audience cannot be proven/)
      expect(submissions).toHaveLength(1)
      expect(h.attachmentRequests).toEqual([])
      expect(h.calls.inserts).toEqual([])
    } finally { await client.close() }
  })

  test('message_send file_path → 字节经 attachments/upload 传到 OSS,commit 以 agent 本人发附件消息(#7290)', async () => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', file_name: 'a b.png', file_path: fixtureFile('src.png', Buffer.from([1, 2, 3])), mime_type: 'image/png' } })
    expect(JSON.parse(text(r))).toMatchObject({ status: 'sent', file_name: 'a b.png', source_link: expect.stringMatching(/^gugu-chat:\/\/00000000-0000-4000-8000-000000000001\//) })
    expect(h.calls.uploads[0][0]).toBe('oss')
    const row = h.calls.inserts[0][1] as Record<string, unknown>
    expect(row).toMatchObject({ content_type: 'attachment', chat_id: '00000000-0000-4000-8000-000000000001', sender_user_id: 'agent-1', file_item_id: W_NEW })
    expect(String(row.content)).toContain('[附件] a b.png')
    // file_put's own placement — into 附件, the attachments folder — then the message names that file; never a commit.
    expect(h.placeBodies).toEqual([expect.objectContaining({ chat_id: '00000000-0000-4000-8000-000000000001', file_name: 'a b.png', folder: '附件', as_user_id: 'agent-1', content_type: 'image/png' })])
    expect(h.shareBodies).toEqual([expect.objectContaining({ item_id: W_NEW, sender_user_id: 'agent-1' })])
    expect(h.commitBodies).toEqual([])
    await client.close()
  })
  test('message_send files → 几个文件是一次发送(一个组号、几个文件),各自照 file_put 放好,文字是最后一个的说明', async () => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const files = [{ file_path: fixtureFile('one.png', Buffer.from([1, 2, 3])) }, { file: `gugu-file://${W_FILE}` }]
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'both', folder: '设计稿/12月', files } })
    const receipt = JSON.parse(text(r))
    expect(receipt).toMatchObject({ status: 'sent', files: [{ file_name: 'one.png', file: `gugu-file://${W_NEW}` }, { file: `gugu-file://${W_FILE}` }] })
    expect(h.placeBodies).toEqual([expect.objectContaining({ file_name: 'one.png', folder: '设计稿/12月' })])
    // gugu#4903 Placed first, then one request writes the send: a reader receives both files at once.
    expect(h.attachmentRequests.filter((url) => url.endsWith('/attachments/share'))).toHaveLength(1)
    const [first, last] = h.shareBodies
    expect([first, last].map((body) => [body!.item_id, body!.send_group_size, body!.caption])).toEqual([[W_NEW, 2, undefined], [W_FILE, 2, 'both']])
    expect(first!.send_group_id).toBe(last!.send_group_id)
    expect(first!.message_id).not.toBe(last!.message_id)
    expect(receipt.message_id).toBe(`msg:${String(last!.message_id)}`)
    await client.close()
  })
  test('message_send files → the new files go up side by side, at most four at once, each once; still one send', async () => {
    const h = harness(['agent-1'])
    const endpoint = await h.deps.attachmentsEndpoint()
    // The send's own per-file tasks, counted as they start and end. The pool starts all it allows at once, so a fifth
    // shows here however slowly its file reaches the upload.
    const { mapWithConcurrency: pool } = await vi.importActual<typeof import('@gugu/core/shared/mapWithConcurrency')>('@gugu/core/shared/mapWithConcurrency')
    let tasks = 0, maxTasks = 0
    vi.mocked(mapWithConcurrency).mockImplementationOnce((items, task, concurrency) => pool(items, async (item, index) => {
      maxTasks = Math.max(maxTasks, ++tasks)
      try { return await task(item, index) } finally { tasks -= 1 }
    }, concurrency))
    let inFlight = 0, maxInFlight = 0
    // And the uploads themselves really overlap: each waits here until four are under way. With fewer side by side, each
    // is let go after a second and the count says so.
    let fourUp!: () => void
    const four = new Promise<void>((resolve) => { fourUp = resolve })
    const counting = (async (url: string, init?: RequestInit) => {
      if (url !== 'https://oss.test/') return endpoint.fetch(url, init)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      if (inFlight === 4) fourUp()
      await Promise.race([four, new Promise((resolve) => setTimeout(resolve, 1_000))])
      inFlight -= 1
      return endpoint.fetch(url, init)
    }) as typeof fetch
    const client = await connect({ ...h.deps, attachmentsEndpoint: async () => ({ ...endpoint, fetch: counting }) })
    const names = ['1.png', '2.png', '3.png', '4.png', '5.png', '6.png']
    const files = names.map((name, index) => ({ file_path: fixtureFile(name, Buffer.from([index])) }))
    const receipt = JSON.parse(text(await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', files } })))
    expect(receipt).toMatchObject({ status: 'sent' })
    expect(h.attachmentRequests.filter((url) => url.endsWith('/attachments/share'))).toHaveLength(1)
    expect(h.shareBodies.map((body) => body.send_group_size)).toEqual([6, 6, 6, 6, 6, 6])
    expect(h.calls.uploads).toHaveLength(6)
    expect(h.placeBodies.map((body) => body.file_name)).toEqual(expect.arrayContaining(names))
    expect(h.placeBodies).toHaveLength(6)
    expect(maxTasks).toBe(4)
    expect(maxInFlight).toBe(4)
    await client.close()
  })
  test.each([
    ['只给一个', { files: [{ file: `gugu-file://${W_FILE}` }] }, /2 to 10 files/],
    ['和 file 一起', { file: `gugu-file://${W_FILE}`, files: [{ file: `gugu-file://${W_FILE}` }, { file: `gugu-file://${W_DOC}` }] }, /give files, or file \/ file_path/],
  ])('message_send files 拒绝 %s,不发任何消息', async (_label, extra, pattern) => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', ...extra } })
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(pattern)
    expect(h.shareBodies).toEqual([])
    await client.close()
  })
  // 「PNG 有时渲染有时不渲染」:agent 这次带没带 mime_type 不该决定它是图还是文件卡片。
  test.each([
    ['不带 mime_type', undefined],
    ['大写 mime_type', 'Image/PNG'],
    ['泛二进制 mime_type', 'application/octet-stream'],
  ])('message_send file_path → .png %s 仍记成 image/png 图片', async (_label, mimeType) => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const args: Record<string, unknown> = { chat_id: '00000000-0000-4000-8000-000000000001', file_path: fixtureFile('chart.PNG', Buffer.from([1, 2, 3])) }
    if (mimeType) args.mime_type = mimeType
    const r = await client.callTool({ name: 'message_send', arguments: args })
    expect(JSON.parse(text(r)).status).toBe('sent')
    expect(h.calls.uploads[0][2]).toBe('image/png')
    const content = String((h.calls.inserts[0][1] as Record<string, unknown>).content)
    expect(content).toContain('[附件] chart.PNG (image/png)')
    expect(content).toContain('[Kind] image')
    await client.close()
  })
  // A path without a suffix says nothing of its type: the name it is stored under does. Named 演示.mp4 it is a video, or
  // the preview cannot play it ("File unavailable right now").
  test('message_send file_path → 盘上文件名不说类型时，按 file_name 的后缀定', async () => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001',
      file_path: fixtureFile('recording', Buffer.from([0, 0, 0, 24])), file_name: '演示.mp4' } })
    expect(JSON.parse(text(r)).status).toBe('sent')
    expect(h.calls.uploads[0][2]).toBe('video/mp4')
    expect(String((h.calls.inserts[0][1] as Record<string, unknown>).content)).toContain('[附件] 演示.mp4 (video/mp4)')
    await client.close()
  })
  // #5828 的判据：传上去的字节必须和盘上那个文件逐字节相同。
  // 旧实现把内容当 content_base64 参数收，调用方（模型）要逐 token 复制那串编码，
  // 漂一次后面全部错位——实测 16 KB 的 HTML 毁掉 60%，而且两侧都不报错。
  test('message_send file_path → 上传的字节与盘上文件逐字节相同', async () => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const payload = Buffer.concat([
      Buffer.from('咕咕 #5828 字节保真\n', 'utf8'),
      Buffer.from(Array.from({ length: 256 }, (_, i) => i)), // 全部 256 个字节值，含 0x00 与控制字符
    ])
    const src = fixtureFile('payload.bin', payload)
    const r = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', file_path: src, mime_type: 'application/octet-stream' },
    })
    expect(JSON.parse(text(r)).status).toBe('sent')
    const sent = h.calls.uploads[0][3] as Buffer
    expect(Buffer.isBuffer(sent)).toBe(true)
    expect(sent.equals(payload)).toBe(true)
    expect(sent.equals(readFileSync(src))).toBe(true)
    const row = h.calls.inserts[0][1] as Record<string, unknown>
    expect(String(row.content)).toContain(`[Size] ${payload.length}`)
    await client.close()
  })
  // 中文名分两处，别混：**用户看到的附件名**保留中文；**存储对象键**必须消成 ASCII——
  // Supabase Storage 对非 ASCII 的 key 直接 400 InvalidKey（#5828 对着本地栈实测过）。
  test('message_send file_path → 附件名保留中文(存的名字是服务端按内容起的,不再由这里拼)', async () => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const src = fixtureFile('咕咕的资本叙事与竞品地图.html', '<p>x</p>')
    const r = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', file_path: src, mime_type: 'text/html' },
    })
    expect(JSON.parse(text(r)).status).toBe('sent')
    // 不给 file_name，就用盘上那个名字——用户看到的是中文原文
    const row = h.calls.inserts[0][1] as Record<string, unknown>
    expect(String(row.content)).toContain('[附件] 咕咕的资本叙事与竞品地图.html')
    await client.close()
  })
  test.each([
    ['缺 file_path', {}, /file_path/],
    ['相对路径', { file_path: 'relative/report.html' }, /must be absolute/],
    ['文件不存在', { file_path: '/nonexistent-5828/report.html' }, /cannot read/],
  ])('message_send file_path 拒绝 %s，且不上传、不插消息', async (_label, extra, pattern) => {
    const h = harness(['agent-1'])
    const err = await callTool('message_send', { chat_id: '00000000-0000-4000-8000-000000000001', ...extra }, h.deps)
      .then(() => null, (e: unknown) => e)
    expect(String((err as Error)?.message ?? err)).toMatch(pattern)
    expect(h.calls.uploads).toHaveLength(0)
    expect(h.calls.inserts).toHaveLength(0)
  })
  test.each([
    ['missing', () => join(fixtureRoot, 'absent-1114.html'), 'ENOENT'],
    ['directory', () => fixtureRoot, 'NOT_A_FILE'],
  ])('message_send #1114: %s source is a typed failure before declaration', async (_label, source, reason) => {
    const h = harness(['agent-1'])
    await expect(callTool('message_send', {
      chat_id: '00000000-0000-4000-8000-000000000001', file_path: source(),
    }, h.deps)).rejects.toMatchObject({ code: 'file_unreadable', reason })
    expect(h.attachmentRequests).toEqual([])
    await h.attachments.resume()
    expect(h.attachmentRequests).toEqual(['https://db.test/functions/v1/attachments/pending'])
    expect(h.commitBodies).toEqual([])
    expect(h.calls.inserts).toEqual([])
  })
  test('message_send #1114: a text read refusal is an MCP error, with no retry or declaration', async () => {
    const h = harness(['agent-1'])
    const source = fixtureFile('unreadable.html', '<p>read refusal</p>')
    const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const reads = vi.mocked(readFile)
    const before = reads.mock.calls.length
    reads.mockRejectedValueOnce(denied)
    const client = await connect(h.deps)
    try {
      const result = await client.callTool({ name: 'message_send', arguments: {
        chat_id: '00000000-0000-4000-8000-000000000001', file_path: source,
      } })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('file_unreadable')
      expect(text(result)).toContain('EACCES')
      expect(text(result)).toContain('permission denied')
      expect(text(result)).not.toContain('uncertain')
      expect(h.attachmentRequests).toEqual([])
      await h.attachments.resume()
      expect(reads.mock.calls.length - before).toBe(1)
      expect(h.attachmentRequests).toEqual(['https://db.test/functions/v1/attachments/pending'])
      expect(h.commitBodies).toEqual([])
      expect(h.calls.inserts).toEqual([])
    } finally { await client.close() }
  })
  test.each(['open', 'hash'] as const)('message_send #1114: file-backed Blob %s failure is terminal before declaration', async stage => {
    const h = harness(['agent-1'])
    const source = fixtureFile('unreadable.png', Buffer.from([1, 2, 3]))
    const denied = stage === 'open'
      ? Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
      : new DOMException('The blob could not be read', 'NotReadableError')
    const opens = vi.mocked(openAsBlob)
    const before = opens.mock.calls.length
    if (stage === 'open') opens.mockRejectedValueOnce(denied)
    else {
      const bytes = new Blob([Buffer.from([1, 2, 3])])
      vi.spyOn(bytes, 'stream').mockImplementation(() => new ReadableStream({ start(controller) { controller.error(denied) } }))
      opens.mockResolvedValueOnce(bytes)
    }
    await expect(callTool('message_send', {
      chat_id: '00000000-0000-4000-8000-000000000001', file_path: source,
    }, h.deps)).rejects.toMatchObject({ code: 'file_unreadable', cause: denied })
    expect(h.attachmentRequests).toEqual([])
    await h.attachments.resume()
    expect(opens.mock.calls.length - before).toBe(1)
    expect(h.attachmentRequests).toEqual(['https://db.test/functions/v1/attachments/pending'])
    expect(h.commitBodies).toEqual([])
    expect(h.calls.inserts).toEqual([])
  })
  test.each([
    ['a changed file', new AttachmentsError('finish', 409, 'upload_mismatch', 'file changed'),
      { upload: 'failed', reason: 'upload_mismatch', note: 'The message was sent, but the file changed after declaration. Do not resend the same message; send the changed file in a new message if needed.' }],
    ['the storage limit', new AttachmentsError('finish', 413, 'denied', 'too large'),
      { upload: 'failed', reason: 'too_large', note: 'The message was sent, but the file exceeds the storage limit and cannot upload. Do not resend the same message.' }],
    ['the storage limit, named', new AttachmentsError('finish', 413, 'too_large', 'too large', undefined, undefined, undefined, 268435456),
      { upload: 'failed', reason: 'too_large', note: 'The message was sent, but the file exceeds the storage limit of 256 MB and cannot upload. Do not resend the same message.' }],
    ['a permanent refusal', new AttachmentsError('finish', 403, 'denied', 'forbidden'),
      { upload: 'failed', reason: 'denied', note: 'The message was sent, but its attachment was refused. Do not send the same message again.' }],
    ['an interrupted upload', new TypeError('fetch failed'),
      { upload: 'retrying', note: 'The attachment is pending and can resume from this machine. Do not send it again.' }],
    ['expired authorization', new AttachmentsError('finish', 401, 'denied', 'expired'),
      { upload: 'retrying', note: 'The attachment is pending and can resume from this machine. Do not send it again.' }],
    ['a missing upload', new AttachmentsError('finish', 404, 'upload_not_found', 'missing'),
      { upload: 'retrying', note: 'The attachment is pending and can resume from this machine. Do not send it again.' }],
    ['an unclassified failure', new Error('unknown storage error'),
      { upload: 'unverified', note: 'The message was sent, but its attachment recovery could not be verified. Do not send the same message again.' }],
  ] as const)('message_send of a whispered file keeps the committed receipt after %s', async (_label, failure, receipt) => {
    // A whisper's file is the one file sent declared (its bytes stay out of the folder and follow the message).
    const h = harness(['agent-1', 'peer-1'])
    const drop = vi.fn()
    const declared = { staging_key: 'staging/owner-1/fixture', sha256: '0'.repeat(64), size_bytes: 3 }
    const declare = vi.fn(async () => {
      const uploaded = Promise.reject(failure)
      void uploaded.catch(() => {})
      return { declared, uploaded }
    })
    const sent = JSON.parse(await callTool('message_send', {
      chat_id: '00000000-0000-4000-8000-000000000001',
      file_path: fixtureFile('declared.png', Buffer.from([1, 2, 3])),
      temporary: true, whisper: true, to_user_ids: ['user:peer-1'],
    }, { ...h.deps, attachments: { declare, drop } }))

    expect(h.commitBodies).toEqual([expect.objectContaining({ ...declared, keep: 'temporary', is_whisper: true })])
    expect(sent).toMatchObject({
      status: 'sent',
      message_id: `msg:${String(h.commitBodies[0]!.message_id)}`,
      file_name: 'declared.png',
      ...receipt,
    })
    expect(declare).toHaveBeenCalledTimes(1)
    expect(h.calls.inserts).toHaveLength(1)
    expect(drop).not.toHaveBeenCalled()
  })

  test('message_send shares the folder file (an old ?v= link is that file), read-only when asked, and trims its caption', async () => {
    const h = harness(['agent-1'])
    const chatId = '00000000-0000-4000-8000-000000000001'
    const share = vi.fn(async (_url: string, init?: RequestInit) => {
      const [body] = JSON.parse(String(init?.body)).files
      return new Response(JSON.stringify({ messages: [{
        id: body.message_id,
        content: '[附件] deck.pdf (application/pdf)\n[Size] 123\n[Kind] file',
        content_type: 'attachment',
        file_item_id: W_FILE,
      }] }))
    })
    const endpoint = await h.deps.attachmentsEndpoint()
    const sent = JSON.parse(await callTool('message_send', {
      chat_id: chatId, text: '  a caption  ', file: `gugu-file://${W_FILE}?v=3`,
    }, { ...h.deps, attachmentsEndpoint: async () => ({ ...endpoint, fetch: share }) }))

    expect(share).toHaveBeenCalledTimes(1)
    const [url, request] = share.mock.calls[0]!
    expect(url).toBe('https://db.test/functions/v1/attachments/share')
    // One file is a send of one.
    expect(JSON.parse(String(request?.body))).toEqual({ files: [{
      item_id: W_FILE, chat_id: chatId, message_id: sent.message_id.slice(4),
      sender_user_id: 'agent-1', thread_root_id: null, caption: 'a caption',
    }] })
    expect(sent).toMatchObject({ status: 'sent', file_name: 'deck.pdf', file: `gugu-file://${W_FILE}`, size_bytes: 123 })
    expect(sent).not.toHaveProperty('version')
    await callTool('message_send', { chat_id: chatId, file: `gugu-file://${W_FILE}`, read_only: true },
      { ...h.deps, attachmentsEndpoint: async () => ({ ...endpoint, fetch: share }) })
    expect(JSON.parse(String(share.mock.calls[1]![1]?.body)).files[0]).toMatchObject({ item_id: W_FILE, read_only: true })
  })

  test('message_send read_only: a new file is put read-only, then sent as it is; read_only without a file is refused', async () => {
    const h = harness(['agent-1'])
    const chat_id = '00000000-0000-4000-8000-000000000001'
    await callTool('message_send', { chat_id, file_path: fixtureFile('contract.pdf', '%PDF-1.4'), read_only: true }, h.deps)
    expect(h.placeBodies).toEqual([expect.objectContaining({ file_name: 'contract.pdf', folder: '附件', read_only: true })])
    expect(h.shareBodies).toEqual([expect.objectContaining({ item_id: W_NEW })])
    expect(h.shareBodies[0]).not.toHaveProperty('read_only')
    expect(h.commitBodies).toEqual([])
    await expect(callTool('message_send', { chat_id, text: 'hi', read_only: true }, h.deps))
      .rejects.toThrow(/^message_send: read_only is for the file you send; give file or file_path$/)
  })

  test('message_send refuses a folder reference in a whisper before sharing', async () => {
    const h = harness(['agent-1', 'peer-1'])
    const endpoint = vi.fn(h.deps.attachmentsEndpoint)
    await expect(callTool('message_send', {
      chat_id: '00000000-0000-4000-8000-000000000001',
      file: `gugu-file://${W_FILE}`, whisper: true, to_user_ids: ['user:peer-1'],
    }, { ...h.deps, attachmentsEndpoint: endpoint })).rejects.toThrow('a whisper cannot carry a file of the chat')
    expect(endpoint).not.toHaveBeenCalled()
  })

  // The bug a folder rule caught (12-06): a device that keeps its files published a sent file with no folder, at the top.
  // Now it is file_put's own placement: into 附件 (or the folder asked for), kept on this device, then shared.
  test('message_send keeps a device-published attachment on that device, in the attachments folder or the one it names', async () => {
    const h = harness(['agent-1'])
    withFolderMaking(h.deps, h.calls.rpcs)
    const chatId = '00000000-0000-4000-8000-000000000001'
    const path = fixtureFile('held.pdf', 'gugu')
    const publishFile = vi.fn(async (..._args: unknown[]) => ({ id: W_FILE, filename: 'held.pdf', kind: 'file', path: '附件/held.pdf' }))
    const sent = JSON.parse(await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'message_send', {
      chat_id: chatId, file_path: path,
    }, h.deps))

    expect(publishFile).toHaveBeenCalledTimes(1)
    expect(publishFile).toHaveBeenCalledWith(chatId, {
      name: 'held.pdf', path: realpathSync(path), size: 4, contentType: 'application/pdf',
    }, 'agent-1', undefined, undefined, '附件')
    expect(h.shareBodies).toEqual([expect.objectContaining({ item_id: W_FILE, message_id: sent.message_id.slice(4), sender_user_id: 'agent-1' })])
    expect(sent).toMatchObject({ status: 'sent', file: `gugu-file://${W_FILE}` })
    // Nothing uploaded: the bytes stay on this device; the message only names the file.
    expect(h.attachmentRequests).toEqual(['https://db.test/functions/v1/attachments/share'])

    await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'message_send', { chat_id: chatId, file_path: path, folder: '设计稿/12月' }, h.deps)
    expect(publishFile.mock.calls[1]?.[5]).toBe('设计稿/12月')
    // folder places a new file only: a folder file sent, or replaced, stays where it is.
    await expect(callToolImpl({ ...TEST_CONTEXT, publishFile }, 'message_send', { chat_id: chatId, file: `gugu-file://${W_FILE}`, folder: 'x' }, h.deps))
      .rejects.toThrow(/^message_send: folder places a new file from file_path/)
  })

  // One decision for every sender: the device's own setting, read by the host publisher at each send.
  // As file_put: a read-only new file goes up through the attachments service, which marks it when it makes it.
  test('message_send from a device that keeps its files puts a read-only new file up as file_put does', async () => {
    const h = harness(['agent-1'])
    const chatId = '00000000-0000-4000-8000-000000000001'
    const publishFile = vi.fn(async () => null)
    await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'message_send', { chat_id: chatId, file_path: fixtureFile('held.pdf', 'gugu'), read_only: true }, h.deps)
    expect(publishFile).not.toHaveBeenCalled()
    expect(h.placeBodies).toEqual([expect.objectContaining({ file_name: 'held.pdf', folder: '附件', read_only: true })])
    expect(h.commitBodies).toEqual([])
  })

  test('message_send uploads when the device uploads what it sends (the publisher answers null)', async () => {
    const h = harness(['agent-1'])
    withFolderMaking(h.deps, h.calls.rpcs)
    const publishFile = vi.fn(async () => null)
    await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'message_send', {
      chat_id: '00000000-0000-4000-8000-000000000001', file_path: fixtureFile('up.pdf', 'gugu'),
    }, h.deps)
    expect(publishFile).toHaveBeenCalledOnce()
    expect(h.placeBodies).toEqual([expect.objectContaining({ file_name: 'up.pdf', folder: '附件' })])
    expect(h.shareBodies).toEqual([expect.objectContaining({ item_id: W_NEW })])
  })

  test('message_send of a whispered file carries its bytes even from a device that keeps its files', async () => {
    const h = harness(['agent-1', 'peer-1'])
    const publishFile = vi.fn(async () => { throw new Error('A local project publication cannot be a whisper') })
    await callToolImpl({ ...TEST_CONTEXT, publishFile }, 'message_send', {
      chat_id: '00000000-0000-4000-8000-000000000001', file_path: fixtureFile('secret.pdf', 'gugu'), whisper: true, to_user_ids: ['user:peer-1'],
    }, h.deps)
    expect(publishFile).not.toHaveBeenCalled()
    expect(h.commitBodies).toEqual([expect.objectContaining({ file_name: 'secret.pdf', is_whisper: true })])
  })

  test('message_send #1114: lost commit answers of a whispered file retain uncertain and one idempotent message', async () => {
    const h = harness(['agent-1', 'peer-1'])
    h.loseCommitAnswers(3)
    const sent = JSON.parse(await callTool('message_send', {
      chat_id: '00000000-0000-4000-8000-000000000001', file_path: fixtureFile('lost-1114.png', Buffer.from([1, 2, 3])), whisper: true, to_user_ids: ['user:peer-1'],
    }, h.deps))
    expect(sent).toMatchObject({ status: 'uncertain', message_id: `msg:${String(h.commitBodies[0]!.message_id)}` })
    expect(h.commitBodies).toHaveLength(3)
    expect(h.commitBodies.every(body => JSON.stringify(body) === JSON.stringify(h.commitBodies[0]))).toBe(true)
    expect(h.calls.inserts).toHaveLength(1)
    expect(sent.note).toContain('Check message_history')
  })
  test.each([
    ['3 字节', 3],
    ['0 字节', 0],
  ])('message_send file_path 尺寸按盘上真实文件算（%s）', async (_label, size) => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const args: Record<string, unknown> = {
      chat_id: '00000000-0000-4000-8000-000000000001',
      file_name: 'report.pdf',
      file_path: fixtureFile('report.pdf', Buffer.alloc(size)),
      mime_type: 'application/pdf',
    }
    const result = await client.callTool({ name: 'message_send', arguments: args })
    expect(result.isError).not.toBe(true)
    const row = h.calls.inserts[0][1] as Record<string, unknown>
    // 新式信封:[附件] / [Size] / [Kind] 三行(没有 [URL],字节由消息指着的条目给)。
    expect(String(row.content).split('\n')).toHaveLength(3)
    expect(String(row.content)).toContain(`[Size] ${size}`)
    expect(row.file_item_id).toBe(W_NEW)
    await client.close()
  })
  test('message_send file_path → 发送被拒:报错原话,没有消息', async () => {
    const h = harness(['agent-1'])
    h.failShare(new Error('the group only lets admins send files'))
    const client = await connect(h.deps)
    const result = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', file_name: 'report.pdf', file_path: fixtureFile('report.pdf') },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('the group only lets admins send files')
    expect(h.calls.inserts).toHaveLength(0)
    await client.close()
  })
  test('名字只是标签(B5b):message_send file_path 按盘上文件定类型,图照样是图', async () => {
    const h = harness(['agent-1'])
    await callTool('message_send', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: fixtureFile('chart.png', Buffer.from([1, 2, 3])), file_name: '销售图 v2.0' }, h.deps)
    expect(h.calls.uploads[0][2]).toBe('image/png')
    expect(String((h.calls.inserts[0][1] as Record<string, unknown>).content)).toContain('[附件] 销售图 v2.0 (image/png)')
  })

  test('message_send file_path(悄悄话):回答丢了 ⇒ 同一次上传、同一个消息 id 重放,只出一条消息;服务端明确拒的(4xx)不重放', async () => {
    const h = harness(['agent-1', 'peer-1'])
    h.loseCommitAnswers(1)
    const whisper = { whisper: true, to_user_ids: ['user:peer-1'] }
    const sent = await callTool('message_send', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: fixtureFile('lost.png', Buffer.from([1, 2, 3])), ...whisper }, h.deps)
    expect(h.commitBodies).toHaveLength(2)
    expect(h.commitBodies[1]).toEqual(h.commitBodies[0])
    expect(h.calls.inserts).toHaveLength(1)
    expect(JSON.parse(sent)).toMatchObject({ status: 'sent', message_id: `msg:${String(h.commitBodies[0]!.message_id)}`, source_link: `gugu-chat://00000000-0000-4000-8000-000000000001/${String(h.commitBodies[0]!.message_id)}` })
    const refused = harness(['agent-1', 'peer-1'])
    refused.failCommit(new Error('the group only lets admins send files'))
    await expect(callTool('message_send', { chat_id: '00000000-0000-4000-8000-000000000001', file_path: fixtureFile('no.png', Buffer.from([1])), ...whisper }, refused.deps)).rejects.toThrow(/only lets admins/)
    expect(refused.commitBodies).toHaveLength(1)
  })

  // No client-side cap: the server's upload permit is the limit, and its refusal names the exact number.
  test('file tools refuse a file above the server permit, with its exact limit, before any byte is stored', async () => {
    const h = harness(['agent-1'])
    const chatResult = await callTool('message_send', {
      chat_id: '00000000-0000-4000-8000-000000000001',
      file_name: 'too-large.bin',
      file_path: sparseFixture('too-large.bin', (25 * 1024 * 1024) + 1),
    }, h.deps)
      .then(() => null, (error: unknown) => error)
    expect(chatResult).toEqual(expect.objectContaining({ message: expect.stringContaining('a file is at most 26214400') }))
    expect(h.calls.uploads).toHaveLength(0)
  })
  // #1244 thread 归属由会话决定:message_send 没有 thread_root_id 这个参数。写类不认识的键直接拒、点名报回去,
  // ❌ 静默删掉照发(那样模型以为自己指定了 thread)。
  test.each([
    ['send', { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', thread_root_id: 'msg:OTHER-THREAD' }],
    ['reply', { chat_id: '00000000-0000-4000-8000-000000000001', text: 'ok', reply_to_message_id: 'msg:m1', to_user_ids: ['user:alice'], thread_root_id: 'msg:OTHER-THREAD' }],
  ])('%s: thread_root_id is not a parameter — refused by name, nothing written (#1244)', async (_, args) => {
    const h = harness(['alice'])
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: args })
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/不认识的参数 thread_root_id;合法参数:chat_id、to_user_ids、reply_to_message_id、whisper、text/)
    expect(h.calls.inserts).toHaveLength(0)
  })
})
describe('restRpc void/空 body 容忍 (#1216)', () => {
  const withFetch = async (impl: () => unknown, fn: () => Promise<void>) => {
    const orig = globalThis.fetch
    globalThis.fetch = (async () => impl()) as unknown as typeof fetch
    try { await fn() } finally { globalThis.fetch = orig }
  }
  test('204/空 body → null（不在空 body 上 JSON.parse）', async () => {
    await withFetch(() => new Response(null, { status: 204 }), async () => {
      await expect(restRpc('retired_probe', {})).resolves.toBeNull()
    })
  })
  test('非空 body → 正常解析', async () => {
    await withFetch(() => new Response('{"x":1}', { status: 200 }), async () => {
      await expect(restRpc('some_rpc', {})).resolves.toEqual({ x: 1 })
    })
  })
  test('!ok → 抛错（含 status）', async () => {
    await withFetch(() => new Response('denied', { status: 403 }), async () => {
      await expect(restRpc('x', {})).rejects.toThrow(/403/)
    })
  })
})
type DirectoryRow = { user_id: string; display_name: string; type: string | null; gugu_number: number | null; is_self: boolean }
describe('message_members = 可寻址名录(spec ⑨)', () => {
  function directoryHarness() {
    const h = harness(['agent-1', 'codex-8-id', 'owner-1'])
    const orig = h.deps.restGet
    h.deps.restGet = async (p: string) => {
      if (p.startsWith('users?id=in')) {
        return [
          { id: 'agent-1', display_name: 'Codex 1', type: 'agent', gugu_number: 1001 },
          { id: 'codex-8-id', display_name: 'Codex 8', type: 'agent', gugu_number: 1008 },
          { id: 'owner-1', display_name: '老板', type: 'human', gugu_number: 7 },
        ]
      }
      return orig(p)
    }
    return h
  }
  test('成员名单带 display_name / type / 咕咕号 → 可按名字反查 user_id', async () => {
    const client = await connect(directoryHarness().deps)
    const rows = JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } }))).items as DirectoryRow[]
    const byName = new Map(rows.map((r) => [r.display_name, r]))
    expect(byName.get('Codex 8')?.user_id).toBe('user:codex-8-id')
    expect(byName.get('Codex 8')?.type).toBe('agent')
    expect(byName.get('Codex 8')?.gugu_number).toBe(1008)
    expect(byName.get('老板')?.type).toBe('human')
    await client.close()
  })
  test('标出 is_self,agent 不会把自己当收件人', async () => {
    const client = await connect(directoryHarness().deps)
    const rows = JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } }))).items as DirectoryRow[]
    expect(rows.find((r) => r.user_id === 'user:agent-1')?.is_self).toBe(true)
    expect(rows.find((r) => r.user_id === 'user:codex-8-id')?.is_self).toBe(false)
    await client.close()
  })
  // 状态两种来源写在行上:跑在这台机器上的读宿主按 agent 的状态流;其余只有云端 presence,是它的宿主发布的副本。
  test.each([false, true])('agent 行保留运行读数,状态筛选按设备在线信号: %s', async (hostOnline) => {
    const h = directoryHarness()
    const baseRpc = h.deps.restRpc
    const presenceAsked: unknown[] = []
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string): Promise<unknown> => {
      if (name === 'get_agent_presence_batch') {
        presenceAsked.push(body.p_agent_user_ids)
        return {
          results: {
            'codex-8-id': {
              status: 'presence',
              // agent 行仍说在线,可达性只看设备;离线时保留读数但不命中状态筛选。
              presence: { agent_status: 'needs_user', agent_status_detail: 'approval', updated_at: '2026-09-26T10:00:00.000Z', derived_status: 'online', device_status: hostOnline ? 'online' : 'offline' },
            },
          },
        }
      }
      return baseRpc(name, body, profile)
    }
    const hostAsked: unknown[] = []
    const client = await connect({
      ...h.deps,
      callSessionHost: async (action: unknown) => {
        hostAsked.push(action)
        return [{ agentUserId: 'agent-1', status: 'working', detail: 'running' }]
      },
    })
    const members = async (args: Record<string, unknown>) =>
      JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', ...args } }))) as {
        total: number; items: Array<Record<string, unknown>>
      }
    const all = await members({})
    const byName = new Map(all.items.map((row) => [row.display_name, row]))
    expect(byName.get('Codex 1')).toMatchObject({ status: 'working', detail: 'running', status_from: 'this_machine' })
    expect(byName.get('Codex 1')).not.toHaveProperty('status_at')
    expect(byName.get('Codex 8')).toMatchObject({
      status: 'needs_user', detail: 'approval', status_from: 'cloud', status_at: '2026-09-26T10:00:00.000Z', host_online: hostOnline,
    })
    expect(byName.get('老板')).not.toHaveProperty('status')
    // 本机有读数的不再去问云端
    expect(hostAsked[0]).toEqual({ action: 'agent-status', agentUserIds: ['agent-1', 'codex-8-id'] })
    expect(presenceAsked[0]).toEqual(['codex-8-id'])
    // 按名字排:翻页有确定的顺序
    expect(all.items.findIndex((row) => row.display_name === 'Codex 1')).toBeLessThan(all.items.findIndex((row) => row.display_name === 'Codex 8'))

    expect((await members({ status: 'approval' })).items.map((row) => row.display_name)).toEqual(hostOnline ? ['Codex 8'] : [])
    expect((await members({ status: 'working' })).items.map((row) => row.display_name)).toEqual(['Codex 1'])
    expect((await members({ type: 'human' })).items.map((row) => row.display_name)).toEqual(['老板'])
    expect((await members({ type: 'agent' })).total).toBe(2)
    await client.close()
  })
  // host_online 只看设备行(#5912 的在线唯一来源):agent 行久没写过(derived_status 离线)而设备在线,那台机器就是在线。
  test('云端行的 host_online 跟设备行走,不跟 agent 行的 last_seen 走', async () => {
    const h = directoryHarness()
    const baseRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string): Promise<unknown> => {
      if (name === 'get_agent_presence_batch') {
        return { results: { 'codex-8-id': { status: 'presence', presence: {
          agent_status: null, agent_status_detail: null, updated_at: '2026-09-26T10:00:00.000Z', derived_status: 'offline', device_status: 'online',
        } } } }
      }
      return baseRpc(name, body, profile)
    }
    const client = await connect({ ...h.deps, callSessionHost: async () => [] })
    const rows = JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } }))).items as Array<Record<string, unknown>>
    expect(rows.find((row) => row.display_name === 'Codex 8')).toMatchObject({ status_from: 'cloud', host_online: true })
    await client.close()
  })
  test('archived cloud status survives an invalid host reply without using stale activity', async () => {
    const h = directoryHarness()
    const restRpc = vi.fn(async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'get_agent_presence_batch') {
        return { results: { 'codex-8-id': { status: 'presence', presence: {
          session_archived_at: '2026-09-26T12:00:00Z', agent_status: 'working', agent_status_detail: 'stale',
        } } } }
      }
      return h.deps.restRpc(name, body, profile)
    })

    const result = JSON.parse(await callTool('message_members', {
      chat_id: '00000000-0000-4000-8000-000000000001',
    }, { ...h.deps, restRpc, callSessionHost: async () => ({ status: 'invalid host reply' }) }))
    expect(result.status_unavailable).toBe('this machine: host returned a non-list result')
    expect(result.items.find((row: DirectoryRow) => row.user_id === 'user:codex-8-id')).toMatchObject({
      status: 'archived', detail: null, status_from: 'cloud', status_at: null, host_online: null,
    })
    expect(result.items.find((row: DirectoryRow) => row.user_id === 'user:agent-1')).not.toHaveProperty('status')
    expect(restRpc).toHaveBeenCalledWith('get_agent_presence_batch', { p_agent_user_ids: ['agent-1', 'codex-8-id'] }, 'identity')
  })

  // 状态是名录的附加信息:读不到时名录照给(寻址靠它),原因写在返回里,❌ 整张失败,也 ❌ 悄悄当没有。
  test('状态读不到时名录照给,返回里写明哪一路读不到;写错的状态词即使一个都筛不中也响亮地拒', async () => {
    const h = directoryHarness()
    const baseRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string): Promise<unknown> => {
      if (name === 'get_agent_presence_batch') throw new Error('command RPC HTTP 503')
      return baseRpc(name, body, profile)
    }
    const client = await connect({ ...h.deps, callSessionHost: async () => { throw new Error('host bridge closed') } })
    const out = JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } })))
    expect(out.total).toBe(3)
    expect(out.items.map((row: DirectoryRow) => row.display_name).sort()).toEqual(['Codex 1', 'Codex 8', '老板'])
    expect(out.status_unavailable).toContain('this machine: host bridge closed')
    expect(out.status_unavailable).toContain('cloud presence: command RPC HTTP 503')
    for (const row of out.items) expect(row).not.toHaveProperty('status')

    const typo = await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', name: 'nobody', status: 'ready' } })
    expect(typo.isError).toBe(true)
    expect(text(typo)).toContain('status must be one of idle, working')
    await client.close()
  })
  test('空群零额外查询(不打 identity)', async () => {
    const h = harness([])
    const paths: string[] = []
    const orig = h.deps.restGet
    h.deps.restGet = async (p: string) => { paths.push(p); return orig(p) }
    const client = await connect(h.deps)
    expect(JSON.parse(text(await client.callTool({ name: 'message_members', arguments: { chat_id: '00000000-0000-4000-8000-000000000001' } })))).toEqual({ total: 0, rows: null, next: null, items: [] })
    expect(paths.some((p) => p.startsWith('users?id=in'))).toBe(false)
    await client.close()
  })
})
// 一条 URL 里带的 id 有上限(共享测试库实测 80 个 UUID 通、100 个 502 Bad Gateway)⇒ 大群、好友多的主人都要按批读。
describe('id 列表不整张拼进一条 URL:每条读 ≤ IN_LIST_BATCH 个 id', () => {
  const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  // 取 `<column>=in.(…)` 括号里的 id(不用正则:括号与点都要转义,抄错了判据就读错对象)。
  const idsIn = (path: string, column: string) => {
    const head = `${column}=in.(`
    const start = path.indexOf(head)
    if (start < 0) return []
    const from = start + head.length
    return path.slice(from, path.indexOf(')', from)).split(',').filter(Boolean).map(decodeURIComponent)
  }
  const big = Array.from({ length: 120 }, (_, i) => uid(i + 1))

  test('判据本身会红:一条带 120 个 id 的读超过上限', () => {
    expect(IN_LIST_BATCH).toBeLessThan(80)
    expect(idsIn(`users?id=in.(${big.join(',')})&select=id`, 'id').length).toBeGreaterThan(IN_LIST_BATCH)
  })

  function bigGroup(members = big) {
    const h = harness(members)
    const userReads: string[] = []
    const orig = h.deps.restGet
    h.deps.restGet = async (path: string) => {
      if (path.startsWith('users?id=in.(')) {
        userReads.push(path)
        return idsIn(path, 'id').map((id) => ({ id, display_name: `Member ${id.slice(-3)}`, type: 'human', gugu_number: null }))
      }
      return orig(path)
    }
    return { h, userReads }
  }

  test('message_members:120 人的群按批读身份,total 是全部人数', async () => {
    const { h, userReads } = bigGroup()
    const out = JSON.parse(await callTool('message_members', { chat_id: '00000000-0000-4000-8000-000000000001', rows: '1' }, h.deps))
    expect(out.total).toBe(120)
    expect(userReads).toHaveLength(Math.ceil(120 / IN_LIST_BATCH))
    for (const path of userReads) expect(idsIn(path, 'id').length).toBeLessThanOrEqual(IN_LIST_BATCH)
    expect(new Set(userReads.flatMap((path) => idsIn(path, 'id')))).toEqual(new Set(big))
  })

  test('message_send:在 120 人的群里点名,核 @ 用的成员身份也按批读', async () => {
    const { h, userReads } = bigGroup(['agent-1', ...big.slice(0, 119)])
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: [`user:${big[0]}`] } })
    expect(text(r)).toMatch(/^sent/)
    expect(userReads.length).toBeGreaterThan(1)
    for (const path of userReads) expect(idsIn(path, 'id').length).toBeLessThanOrEqual(IN_LIST_BATCH)
    await client.close()
  })

  test('owner_friends_list:120 个好友按批读身份;置顶那一路每条 URL 也只带一批 id', async () => {
    const pinnedDms = Array.from({ length: 60 }, (_, i) => `dm-${i}`)
    const reads: string[] = []
    const restGet = vi.fn(async (path: string) => {
      reads.push(path)
      if (path.startsWith('active_friendships?')) return big.map((id) => ({ user_a_id: 'owner-1', user_b_id: id, created_at: '2026-11-01T12:34:56+00:00' }))
      if (path.startsWith('users?id=in.(')) {
        return idsIn(path, 'id').map((id) => ({ id, display_name: `Friend ${id.slice(-3)}`, type: 'human', gugu_number: null, avatar: null, bio: null }))
      }
      if (path.startsWith('contact_overrides?')) return []
      if (path === 'active_members?user_id=eq.owner-1&is_pinned=is.true&select=chat_id') return pinnedDms.map((chat_id) => ({ chat_id }))
      if (path.startsWith('chats?id=in.(')) return idsIn(path, 'id').map((id) => ({ id }))
      if (path.startsWith('active_members?chat_id=in.(')) {
        return idsIn(path, 'chat_id').map((chatId) => ({ chat_id: chatId, user_id: big[Number(chatId.slice(3))] }))
      }
      throw new Error(`unexpected restGet path: ${path}`)
    })
    const out = JSON.parse(await callTool('owner_friends_list', { rows: '1-200' }, { restGet }))
    expect(out.total).toBe(120)
    expect(out.items.filter((row: { pinned: boolean }) => row.pinned)).toHaveLength(60)
    for (const path of reads.filter((p) => p.includes('=in.('))) {
      const column = path.startsWith('active_members') ? 'chat_id' : 'id'
      expect(idsIn(path, column).length, path.slice(0, 40)).toBeLessThanOrEqual(IN_LIST_BATCH)
      expect(path.match(/=in\./g)).toHaveLength(1)
    }
    expect(reads.filter((p) => p.startsWith('users?id=in.('))).toHaveLength(Math.ceil(120 / IN_LIST_BATCH))
  })
})
describe('MCP 工具对外声明的入参 schema', () => {
  const MESSAGE_REFERENCE_FIELDS = new Set([
    'reply_to_message_id',
    'source_message_id',
    'source_message_ids',
    'thread_root_id',
  ])
  function isAgentOwnedMessageIdField(field: string): boolean {
    const normalized = field.toLowerCase()
    if (MESSAGE_REFERENCE_FIELDS.has(normalized)) return false
    if (normalized === 'message_id') return true
    if (/^(?:client|request|idempotency|deduplication)(?:_|$).*(?:id|key)$/.test(normalized)) return true
    return /^(?:outgoing|sent|own|self)_message_id$/.test(normalized)
  }
  function findAgentOwnedMessageIdFields(schema: unknown, path: string[] = []): string[] {
    if (!schema || typeof schema !== 'object') return []
    const record = schema as Record<string, unknown>
    const found: string[] = []
    const properties = record.properties
    if (properties && typeof properties === 'object') {
      for (const [field, child] of Object.entries(properties as Record<string, unknown>)) {
        const childPath = [...path, field]
        if (isAgentOwnedMessageIdField(field)) found.push(childPath.join('.'))
        found.push(...findAgentOwnedMessageIdFields(child, childPath))
      }
    }
    for (const key of ['items', 'additionalProperties', 'anyOf', 'oneOf', 'allOf']) {
      const child = record[key]
      if (Array.isArray(child)) {
        for (const entry of child) found.push(...findAgentOwnedMessageIdFields(entry, path))
      } else {
        found.push(...findAgentOwnedMessageIdFields(child, path))
      }
    }
    return found
  }
  test('all MCP input schemas forbid agent-owned message identifiers while allowing source references', async () => {
    const server = createGuguImServer({})
    registerGuguSessionTools(server, undefined, passThrough)
    registerGuguAppTools(server, undefined, passThrough)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'message-id-schema-probe', version: '1' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    const { tools } = await client.listTools()
    const violations = tools.flatMap((tool) =>
      findAgentOwnedMessageIdFields(tool.inputSchema)
        // This is an existing admission record to decide, rather than a caller-created message ID.
        .filter((field) => !(tool.name === 'group_join_decide' && field === 'request_id'))
        .map((field) => `${tool.name}.${field}`),
    )
    expect(violations).toEqual([])
    const reply = tools.find((tool) => tool.name === 'message_send')
    expect(findAgentOwnedMessageIdFields(reply?.inputSchema)).toEqual([])
    expect((reply?.inputSchema as { properties?: Record<string, unknown> }).properties?.reply_to_message_id).toBeTruthy()
    await client.close()
  })
  test('chat 工具的对外 schema 都显式要求 chat_id', async () => {
    const server = createGuguImServer({})
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'schema-probe', version: '1' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    const { tools } = await client.listTools()
    for (const name of ['message_send', 'message_history', 'message_members', 'message_rules']) {
      const tool = tools.find((candidate) => candidate.name === name)
      expect(tool, `${name} 在工具表里`).toBeTruthy()
      expect(toolRequiresChatId(tool?.inputSchema as Record<string, unknown>), name).toBe(true)
    }
    // message_search 不带 chat_id = 搜 agent 自己在的全部会话。
    expect(toolRequiresChatId(tools.find((candidate) => candidate.name === 'message_search')?.inputSchema as Record<string, unknown>)).toBe(false)
    await client.close()
  })
  test('route provenance names the delivery envelope, without restating the discipline', async () => {
    const server = createGuguImServer({})
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'route-provenance-probe', version: '1' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    const tools = (await client.listTools()).tools
    const send = tools.find((tool) => tool.name === 'message_send')
    expect(JSON.stringify(send?.inputSchema ?? {})).toContain('gugu_delivery envelope')
    for (const tool of tools) {
      expect(tool.description ?? '', tool.name).not.toContain('Answer on the channel')
      expect(JSON.stringify(tool.inputSchema ?? {}), tool.name).not.toContain('Answer on the channel')
    }
    await client.close()
  })
  test('provider-neutral message tool metadata contract', async () => {
    const server = createGuguImServer({})
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'metadata-probe', version: '1' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    const tools = (await client.listTools()).tools
    const send = tools.find((tool) => tool.name === 'message_send')
    expect(send?.description).toBeTruthy()
    expect(send?.description).toContain('reply_to_message_id')
    expect(send?.description).toContain('session_message')
    expect(send?.description).toContain('multiple distinct calls')
    // #6192:harness 的名字装饰不在工具描述里 —— 它由会话自述块按这一家的能力声明渲染。
    expect(send?.description).not.toMatch(/mcp__|gugu_<tool>/)
    const history = tools.find((tool) => tool.name === 'message_history')
    expect(history?.description).toContain('timeline')
    // No sub-thread to read: the product shows one timeline per chat; a separate discussion is a topic, its own chat.
    expect((history?.inputSchema as { properties?: Record<string, unknown> })?.properties?.thread_root_id).toBeUndefined()
    expect(history?.description).not.toContain('thread')
    for (const def of TOOL_DEFS as Array<{ name: string; description: string }>) {
      expect(def.description, def.name).not.toMatch(/exactly once|only tool|must reply|must send|immediately|first call|never guess|never assume|obligatory|rejected once|send separate|at least one|必须回复|立即回复|只能调用|必须发送/i)
    }
    const schema = send?.inputSchema as Record<string, unknown>
    expect(schema.oneOf).toBeUndefined()
    expect(schema.anyOf).toBeUndefined()
    expect([...(schema.required as string[])].sort()).toEqual(['chat_id'])
    const properties = schema.properties as Record<string, Record<string, unknown>>
    expect(properties.action).toBeUndefined()
    expect(properties.chat_id).toBeTruthy()
    const recipientSchema = properties.to_user_ids as Record<string, unknown>
    const recipientItems = recipientSchema.items as Record<string, unknown>
    expect(recipientSchema.type).toBe('array')
    expect(String(recipientSchema.description)).toContain('"*" is @all')
    expect(recipientItems).toMatchObject({ type: 'string' })
    // 上下文工程第一批 P5:地址三种写法在数组外层说一次,元素上不再重复。
    expect(String(recipientSchema.description)).toContain('user:<id>')
    expect(String(recipientSchema.description)).toContain('session:<id>')
    expect(String(recipientSchema.description)).toContain('gugu:<number>')
    expect(recipientItems.description).toBeUndefined()
    const sessionMessage = SESSION_TOOL_DEFS.find((tool) => tool.name === 'session_message')
    expect(sessionMessage?.description).toContain('gugu:<number>')
    expect(sessionMessage?.schema.safeParse({ to: ['gugu:8'], text: 'x' }).success).toBe(true)
    expect(sessionMessage?.schema.safeParse({ to: ['8'], text: 'x' }).success).toBe(false)
    const lookup = tools.find((tool) => tool.name === 'profile_lookup')
    const lookupNumber = (lookup?.inputSchema as { properties?: Record<string, Record<string, unknown>> })?.properties?.gugu_number
    expect(String(lookupNumber?.description)).toContain('gugu:8')
    expect(String(lookupNumber?.description)).toContain('user:<uuid>')
    expect(JSON.stringify(lookupNumber)).toContain('gugu:')
    expect(JSON.stringify(lookupNumber)).toContain('user:')
    const reply = tools.find((tool) => tool.name === 'message_send')
    const replyProperties = (reply?.inputSchema as { properties?: Record<string, Record<string, unknown>> })?.properties
    expect(replyProperties?.reply_to_message_id?.description).toContain('source message this replies to')
    expect(replyProperties?.reply_to_message_id?.description).toContain('use topic_open')
    const sendDef = TOOL_DEFS.find((tool: { name: string }) => tool.name === 'message_send')
    const replyDef = TOOL_DEFS.find((tool: { name: string }) => tool.name === 'message_send')
    const historyDef = TOOL_DEFS.find((tool: { name: string }) => tool.name === 'message_history')
    const searchDef = TOOL_DEFS.find((tool: { name: string }) => tool.name === 'message_search')
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: ['user:u1', 'user:u2'] }).success).toBe(true)
    expect(replyDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', reply_to_message_id: 'msg:m1' }).success).toBe(true)
    expect(historyDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001' }).success).toBe(true)
    expect(searchDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', query: 'x' }).success).toBe(true)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: '["u1"]' }).success).toBe(true)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: 'u1' }).success).toBe(false)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: '' }).success).toBe(false)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: '   ' }).success).toBe(false)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: '[bad]' }).success).toBe(false)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: [1] }).success).toBe(false)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: [' '] }).success).toBe(false)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: ['\t'] }).success).toBe(false)
    expect(sendDef?.schema.safeParse({ chat_id: '00000000-0000-4000-8000-000000000001', text: 'x', to_user_ids: ['user:u1', ' '] }).success).toBe(false)
    await client.close()
  })
  // GUYI-AI/gugu-dev#1992 group rules reach the agent as a notice in its inbox (kept for its next turn); sending is not
  // gated on having read them.
  test('a group with rules: the first send goes through, rules unread', async () => {
    const h = harness(['agent-1', 'alice'], '本群规矩：先给检索式再给结论。')
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: ['user:alice'] } })
    expect(text(r)).toMatch(/^sent/)
    expect(h.calls.inserts).toHaveLength(1)
    await client.close()
  })
})
describe('#3805 运行时分叉:IM 工具注册照旧,执行一律拒', () => {
  async function connectWith(context: Record<string, unknown>): Promise<Client> {
    const server = createGuguImServerImpl(() => context, { trackRequest: passThrough })
    serveToolsList(server, () => context)
    const [ct, st] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'fork-test', version: '1.0.0' })
    await Promise.all([server.connect(st), client.connect(ct)])
    return client
  }
  const forkContext = { ...TEST_CONTEXT, forkOf: 'Codex 3' }
  test('工具清单与来源一字不差 —— 前缀不变,继承来的上下文才还能命中缓存', async () => {
    const plain = await connectWith({ ...TEST_CONTEXT })
    const fork = await connectWith(forkContext)
    const listOf = async (c: Client) => JSON.stringify((await c.listTools()).tools)
    expect(await listOf(fork)).toBe(await listOf(plain))
    await plain.close()
    await fork.close()
  })
  test('每一个 IM 工具都拒,并说清分叉自谁', async () => {
    for (const def of TOOL_DEFS as Array<{ name: string }>) {
      await expect(
        callToolImpl(forkContext, def.name, {}, {}),
        `${def.name} 必须被拒`,
      ).rejects.toThrow(/runtime fork of Codex 3/)
    }
  })
  test('端到端:真 transport 上、参数完全合法的一次发送也照拒', async () => {
    const client = await connectWith(forkContext)
    const r = await client.callTool({
      name: 'message_send',
      arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'hi', to_user_ids: ['user:alice'] },
    })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Codex 3')
    expect(text(r)).toContain('is a runtime fork of')
    await client.close()
  })
  test('反例:不是分叉就不该被这条闸拦(否则整个 IM 面被误伤也照样绿)', async () => {
    await expect(callToolImpl({ ...TEST_CONTEXT }, 'message_conversations', {}, {})).rejects.not.toThrow(
      /runtime fork/,
    )
  })
  test('来源没有显示名时不编名字,话仍然说得完整', async () => {
    await expect(
      callToolImpl({ ...TEST_CONTEXT, forkOf: '' }, 'message_send', {}, {}),
    ).rejects.toThrow(/the source session/)
  })
})

// #6835 悄悄话 = `whisper` 标志 + 只点一个人的 to_user_ids,只在主线里说。
// 写入走同一条插入路径,行上是 is_whisper + 那一个收件人;地址解析与非成员检查就是普通发送那一套。
describe('topic receipts reflect the authenticated agent and the database result', () => {
  const sourceChatId = '00000000-0000-4000-8000-000000000001'
  const sourceMessageId = '00000000-0000-4000-8000-000000000002'
  const topicId = '00000000-0000-4000-8000-000000000003'
  const invitedId = '00000000-0000-4000-8000-000000000004'

  test.each([false, true])('topic_open describes the roster based on readability: %s', async (readable) => {
    const h = harness(['agent-1'])
    const restRpc = vi.fn(async (name: string, body: Record<string, unknown>) => {
      if (name === 'create_topic') return [{ chat_id: topicId }]
      if (name === 'list_member_ids' && body.p_chat_id === topicId) return readable ? [{ user_id: 'agent-1' }] : []
      return h.deps.restRpc(name, body)
    })
    const result = JSON.parse(await callTool('topic_open', {
      chat_id: sourceChatId,
      source_message_id: `msg:${sourceMessageId}`,
      name: '  Follow-up  ',
      to_user_ids: [`user:${invitedId}`],
    }, { ...h.deps, restRpc }))
    expect(restRpc).toHaveBeenCalledWith('create_topic', {
      p_source_chat_id: sourceChatId, p_source_message_id: sourceMessageId, p_name: 'Follow-up',
      p_member_user_ids: [invitedId], p_as_user_id: 'agent-1',
    })
    expect(restRpc).toHaveBeenCalledWith('list_member_ids', { p_chat_id: topicId, p_as_user_id: 'agent-1' })
    expect(result).toMatchObject({ chat_id: topicId, link: `gugu-chat://${topicId}` })
    if (readable) {
      expect(result).toMatchObject({ member_user_ids: ['user:agent-1'], not_added_user_ids: [invitedId] })
      expect(result).not.toHaveProperty('member_user_ids_unavailable')
    } else {
      expect(result.member_user_ids_unavailable).toContain('member list is not readable')
      expect(result).not.toHaveProperty('not_added_user_ids')
    }
  })

  describe('a sandboxed agent brings no one into a group, itself included', () => {
    const [group, topic] = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1']
    /** `seated`: who is in the group now; the topic grew from it, and its own list says nothing here. `left`: who is still in it once a file's bytes are up. */
    const boxed = (seated: string[] | Error, left = seated) => {
      const h = harness(['agent-1', 'alice', 'agent-2'])
      const wrote: string[] = []
      const { context, injected } = splitTestDeps({ ...h.deps, restRpc: async (name: string, body: Record<string, unknown>) => {
        if (name === 'chat_facts') return [{ id: body.p_chat_id, kind: body.p_chat_id === topic ? 'topic' : 'group', source_chat_id: body.p_chat_id === topic ? group : null }]
        if (name === 'list_member_ids' && body.p_chat_id === group) {
          const now = h.calls.uploads.length ? left : seated
          if (now instanceof Error) throw now
          return now.map((user_id) => ({ user_id }))
        }
        if (name === 'create_topic') { wrote.push(name); return [{ chat_id: topic }] }
        if (name === 'send_widget') { wrote.push(name); return [{ message_id: W_NEW, widget_id: W_OTHER }] }
        return h.deps.restRpc(name, body)
      } })
      return { h, wrote: () => [...wrote, ...h.calls.inserts, ...h.placeBodies, ...h.shareBodies, ...h.commitBodies],
        call: (sandboxed: boolean, name: string, args: Record<string, unknown>) => {
          const caller = { ...context, sandboxed: () => sandboxed }
          return name === 'widget_send' ? sendWidgetOf(caller, args, JSON.stringify({ v: 2, text: 'x', app: 'a', view: 'v' }), injected)
            : callToolImpl(caller, name, args, injected)
        } }
    }
    const FILE = `gugu-file://${W_FILE}`
    const TRIES = [
      ['message_send', { chat_id: topic, text: 'hi', to_user_ids: [] }],
      ['message_send', { chat_id: topic, text: 'a file of the folder', to_user_ids: [], file: FILE }],
      ['message_send', { chat_id: topic, text: 'two of them', to_user_ids: [], files: [{ file: FILE }, { file: FILE }] }],
      ['message_send', { chat_id: topic, text: 'a new file', to_user_ids: [], file_path: fixtureFile('a.pdf') }],
      ['message_send', { chat_id: topic, text: 'to one of them', to_user_ids: ['user:alice'], whisper: true, file_path: fixtureFile('b.pdf') }],
      ['widget_send', { chat_id: topic }],
      ['topic_invite', { chat_id: topic, text: 'come', to_user_ids: ['user:alice'] }],
      ['topic_open', { chat_id: group, name: 'x' }],
      ['file_put', { chat_id: topic, file_path: fixtureFile('c.pdf') }],
    ] as const

    test.each(TRIES)('%s %j is refused where only its owner is, with what to do', async (name, args) => {
      const room = boxed(['owner-1', 'alice'])
      await expect(room.call(true, name, args)).rejects.toThrow('请主人先把它拉进那个群')
      expect(room.wrote()).toEqual([])
      await boxed(['agent-1', 'alice']).call(true, name, args)
    })

    test.each(TRIES)('%s %j is refused when that cannot be told', async (name, args) => {
      const room = boxed(new Error('timed out'))
      await expect(room.call(true, name, args)).rejects.toThrow('没查到那个群里有谁')
      expect(room.wrote()).toEqual([])
    })

    test.each(TRIES.filter(([, args]) => 'file_path' in args && !('whisper' in args)))('%s %j is refused when it is taken out of the group while the file goes up', async (name, args) => {
      const room = boxed(['agent-1', 'alice'], ['alice'])
      await expect(room.call(true, name, args)).rejects.toThrow('请主人先把它拉进那个群')
      expect(room.h.calls.uploads).toHaveLength(1)
      expect(room.wrote()).toEqual([])
    })

    test('topic_open names only who is in the group already', async () => {
      const args = { chat_id: group, name: 'x', to_user_ids: ['user:alice', 'user:agent-2'] }
      const room = boxed(['agent-1', 'alice'])
      await expect(room.call(true, 'topic_open', args)).rejects.toThrow(/这些不在：agent-2/)
      expect(room.wrote()).toEqual([])
      await room.call(false, 'topic_open', args)
      await boxed(['agent-1', 'alice', 'agent-2']).call(true, 'topic_open', args)
      expect(room.wrote()).toEqual(['create_topic'])
    })

    describe('and leaves who may come into one to its owner', () => {
      const info = { id: group, my_role: 'admin', can_manage: true, can_dissolve: false, can_archive_topic: true, join_mode: 'open', join_token: 'k' }
      const admin = () => {
        const h = harness()
        const asked = vi.fn(async (name: string, body: Record<string, unknown>) => {
          if (name === 'group_info_as' || name === 'update_group_as') return info
          if (name === 'list_owner_groups_as') return [{ chat_id: group, name: 'x', join_token: 'k' }]
          return h.deps.restRpc(name, body)
        })
        const { context, injected } = splitTestDeps({ ...h.deps, restRpc: asked })
        return { asked, call: (sandboxed: boolean, name: string, args: Record<string, unknown>) =>
          callToolImpl({ ...context, sandboxed: () => sandboxed }, name, args, injected) }
      }

      test.each([['join_mode', 'open'], ['invite_link_enabled', true], ['allow_member_invite', true], ['agent_join_approval', false]])(
        'group_update with %s changes nothing, and says who can', async (setting, value) => {
          const room = admin()
          const args = { chat_id: group, changes: { name: 'y', [setting]: value } }
          await expect(room.call(true, 'group_update', args)).rejects.toThrow(new RegExp(`不能改谁能进群（${setting}）.*请主人自己在群设置里改`))
          expect(room.asked.mock.calls.map(([name]) => name)).not.toContain('update_group_as')
          await room.call(false, 'group_update', args)
          expect(room.asked.mock.calls.map(([name]) => name)).toContain('update_group_as')
        })

      test.each([
        ['group_update', { chat_id: group, changes: { name: 'y', description: 'd', rules: 'r' } }],
        ['group_info', { chat_id: group }],
        ['group_list', {}],
      ])('%s answers without the group\'s join token', async (name, args) => {
        const [inside, outside] = [await admin().call(true, name, args), await admin().call(false, name, args)]
        expect(outside).toContain('join_token')
        expect(inside).not.toContain('join_token')
        const drop = (key: string, value: unknown) => key === 'join_token' ? undefined : value
        expect(JSON.parse(inside)).toEqual(JSON.parse(outside, drop))
      })
    })

    // A new parameter here may be one more way into a group: decide what a sandboxed agent may do with it, then list it.
    test('has looked at every parameter of the tools that could bring someone into a group', () => {
      type Shape = { properties?: Record<string, Shape>; anyOf?: Shape[]; oneOf?: Shape[]; items?: Shape }
      const names = (schema: z.ZodType): string[] => {
        const walk = (node: Shape, at: string): string[] => [
          ...Object.entries(node.properties ?? {}).flatMap(([name, child]) => [`${at}${name}`, ...walk(child, `${at}${name}.`)]),
          ...[...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.items ? [node.items] : [])].flatMap((child) => walk(child, at)),
        ]
        return [...new Set(walk(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Shape, ''))]
      }
      const schemas = new Map<string, z.ZodType>([...TOOL_DEFS, ...SESSION_TOOL_DEFS].map((def: { name: string; schema: z.ZodType }) => [def.name, def.schema]))
      schemas.set('widget_send', WIDGET_SEND_ARGS)
      const looked = Object.fromEntries(['group_create', 'group_update', 'group_set_role', 'topic_open', 'topic_invite', 'message_send', 'file_put', 'widget_send',
        'session_spawn', 'session_set_parent'].map((name) => [name, names(schemas.get(name)!).join(' ')]))
      expect(looked).toEqual({
        group_create: 'name members',
        group_update: 'chat_id changes changes.name changes.description changes.rules changes.join_mode changes.allow_member_invite changes.agent_join_approval '
          + 'changes.invite_link_enabled changes.max_members changes.hide_history changes.agent_flood_threshold',
        group_set_role: 'chat_id member role listen_mode',
        topic_open: 'chat_id source_message_id name to_user_ids',
        topic_invite: 'chat_id to_user_ids text',
        message_send: 'chat_id to_user_ids reply_to_message_id whisper text reuse_sticker_from sticker_name file_path file_name mime_type folder read_only '
          + 'temporary file stamp files files.file files.file_path files.file_name files.mime_type',
        file_put: 'chat_id file_path file_name mime_type folder read_only temporary file stamp',
        widget_send: 'chat_id app view text height data pin reply_to_message_id',
        session_spawn: 'prompt source_link title device cwd parent_session_id transport harness model thinking sandbox chat_id',
        session_set_parent: 'session_id parent_session_id',
      })
    })
  })

  test('topic_open without a source passes none: the topic is about no one message', async () => {
    const h = harness(['agent-1'])
    const restRpc = vi.fn(async (name: string, body: Record<string, unknown>) => {
      if (name === 'create_topic') return [{ chat_id: topicId }]
      if (name === 'list_member_ids' && body.p_chat_id === topicId) return [{ user_id: 'agent-1' }]
      return h.deps.restRpc(name, body)
    })
    for (const source of [{}, { source_message_id: '  ' }]) {
      await callTool('topic_open', { chat_id: sourceChatId, name: 'Release notes', ...source }, { ...h.deps, restRpc })
    }
    expect(restRpc.mock.calls.filter(([name]) => name === 'create_topic').map(([, body]) => body)).toEqual(Array(2).fill({
      p_source_chat_id: sourceChatId, p_source_message_id: null, p_name: 'Release notes', p_member_user_ids: null, p_as_user_id: 'agent-1',
    }))
  })

  test('topic_list uses the agent and topic_delete sends the exact confirmation name', async () => {
    const h = harness()
    const name = '  Exact topic name  '
    const restRpc = vi.fn(async (rpc: string, body: Record<string, unknown>) => {
      if (rpc === 'list_topics_of_chat') return [{ chat_id: topicId, name, is_participant: true }]
      if (rpc === 'chat_facts' && body.p_chat_id === topicId) return [{ id: topicId, kind: 'topic' }]
      if (rpc === 'archive_topic_as') return { chat_id: topicId, status: 'archived' }
      return h.deps.restRpc(rpc, body)
    })
    const deps = { ...h.deps, restRpc }
    const list = JSON.parse(await callTool('topic_list', { chat_id: sourceChatId, participating: true }, deps))
    expect(list.items).toEqual([{ chat_id: topicId, name, is_participant: true, link: `gugu-chat://${topicId}` }])
    const removed = JSON.parse(await callTool('topic_delete', { chat_id: topicId, confirm_name: name }, deps))
    expect(removed).toEqual({ chat_id: topicId, status: 'archived' })
    expect(restRpc).toHaveBeenCalledWith('list_topics_of_chat', { p_source_chat_id: sourceChatId, p_as_user_id: 'agent-1' })
    expect(restRpc).toHaveBeenCalledWith('archive_topic_as', {
      p_chat_id: topicId, p_as_user_id: 'agent-1', p_confirm_name: name,
    })
  })
})

test('download_file reports a late failure once and then starts a fresh read', async () => {
  const h = harness()
  const home = mkdtempSync(join(fixtureRoot, 'download-store-'))
  const source = { file: `gugu-file://${W_FILE}` }
  const lateRead = Promise.withResolvers<never>()
  const failure = new Error('connection closed after the call returned')
  const bytes = Buffer.from([11, 12, 13])
  const resolveFile = vi.fn()
    .mockImplementationOnce(() => lateRead.promise)
    .mockImplementationOnce(() => verifiedFileHandle(bytes))
  const download = () => callToolImpl({ ...TEST_CONTEXT, guguHome: home }, 'download_file', source, {
    ...h.deps, resolveFile,
  })

  try {
    const callBudgetMs = 60_000
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const waiting = download()
      await vi.advanceTimersByTimeAsync(0)
      expect(resolveFile).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      await vi.advanceTimersByTimeAsync(callBudgetMs)
      const transfer = JSON.parse(await waiting)
      expect(transfer).toEqual({ status: 'transferring', state: 'waiting_sender', waited_ms: callBudgetMs,
        next: 'call download_file again with the same file' })
      lateRead.reject(failure)
      await vi.advanceTimersByTimeAsync(0)
      await expect(download()).rejects.toBe(failure)
      expect(resolveFile).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }

    // The retry can await real filesystem I/O.
    const saved = JSON.parse(await download())
    expect(saved.file).toBe(`gugu-file://${W_FILE}`)
    expect(readFileSync(saved.file_path)).toEqual(bytes)
    expect(resolveFile).toHaveBeenCalledTimes(2)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

describe('group tools keep the authenticated agent at the RPC boundary', () => {
  const chatId = '00000000-0000-4000-8000-000000000001'
  const groupInfo = { id: chatId, my_role: 'admin', can_manage: true, can_dissolve: false, can_archive_topic: true }

  test.each([
    {
      tool: 'group_add_agent', args: { chat_id: chatId }, rpc: 'add_group_agent',
      params: { p_chat_id: chatId, p_agent_user_id: 'agent-1', p_message: null, p_as_task: false },
      receipt: { chat_id: chatId, status: 'pending_approval' },
    },
    {
      tool: 'group_set_role', args: { chat_id: chatId, listen_mode: 'passive' }, rpc: 'set_agent_listen_mode_as',
      params: { p_chat_id: chatId, p_agent_user_id: 'agent-1', p_mode: 'passive' },
      receipt: { chat_id: chatId, user_id: 'agent-1', listen_mode: 'passive' },
    },
    {
      tool: 'group_set_role', args: { chat_id: chatId, member: 'user:peer-1', role: 'admin' }, rpc: 'set_group_member_role_as',
      params: { p_chat_id: chatId, p_member_user_id: 'peer-1', p_role: 'admin' },
      receipt: { chat_id: chatId, user_id: 'peer-1', role: 'admin' },
    },
    {
      tool: 'group_remove_member', args: { chat_id: chatId, member: 'user:peer-1' }, rpc: 'remove_group_member_as',
      params: { p_chat_id: chatId, p_member_user_id: 'peer-1' },
      receipt: { chat_id: chatId, user_id: 'peer-1', status: 'removed' },
    },
    {
      tool: 'group_update', args: { chat_id: chatId, changes: { rules: '', hide_history: false } }, rpc: 'update_group_as',
      params: { p_chat_id: chatId, p_changes: { group_prompt: '', hide_history: false } },
      receipt: groupInfo,
    },
    {
      tool: 'group_announcement_update', args: { announcement_id: 'note-1', changes: { text: 'Updated', pinned: false } },
      rpc: 'update_group_announcement_as',
      params: { p_announcement_id: 'note-1', p_changes: { content: 'Updated', pinned: false } },
      receipt: { id: 'note-1', pinned: false },
    },
    {
      tool: 'group_announcement_delete', args: { announcement_id: 'note-1' }, rpc: 'delete_group_announcement_as',
      params: { p_announcement_id: 'note-1' },
      receipt: { id: 'note-1', status: 'deleted' },
    },
    {
      tool: 'group_join_decide', args: { request_id: 'request-1', accept: false }, rpc: 'decide_group_join',
      params: { p_request_id: 'request-1', p_accept: false },
      receipt: { request_id: 'request-1', status: 'rejected' },
    },
  ])('$tool passes $rpc its precise fields', async ({ tool, args, rpc: name, params, receipt }) => {
    const h = harness()
    const restRpc = vi.fn(async (called: string, body: Record<string, unknown>) => (
      called === name ? receipt : h.deps.restRpc(called, body)
    ))
    const result = JSON.parse(await callTool(tool, args, { ...h.deps, restRpc }))

    expect(restRpc.mock.calls.filter(([called]) => called !== 'chat_facts')).toEqual([
      [name, { ...params, p_as_user_id: 'agent-1' }],
    ])
    const expected = 'user_id' in receipt ? { ...receipt, user_id: `user:${receipt.user_id}` } : receipt
    expect(result).toMatchObject(expected)
  })

  test('group_info does not run the admin RPC for a topic', async () => {
    const h = harness()
    const restRpc = vi.fn(async () => [{ id: chatId, kind: 'topic' }])
    await expect(callTool('group_info', { chat_id: chatId }, { ...h.deps, restRpc }))
      .rejects.toThrow('group_info: chat_id must identify a group')
    expect(restRpc).toHaveBeenCalledTimes(1)
    expect(restRpc).toHaveBeenCalledWith('chat_facts', { p_chat_id: chatId, p_as_user_id: 'agent-1' })
  })
})

describe('message_send whisper (#6835)', () => {
  async function send(h: ReturnType<typeof harness>, args: Record<string, unknown>, context: Record<string, unknown> = TEST_CONTEXT) {
    const server = createGuguImServerImpl(() => context, { trackRequest: passThrough, ...h.deps })
    const [ct, st] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await Promise.all([server.connect(st), client.connect(ct)])
    try {
      return await client.callTool({ name: 'message_send', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', text: 'psst', ...args } })
    } finally {
      await client.close()
    }
  }
  function asChat(h: ReturnType<typeof harness>, kind: string, topicMembers?: string[]) {
    const baseRestRpc = h.deps.restRpc
    h.deps.restRpc = async (name: string, body: Record<string, unknown>, profile?: string) => {
      if (name === 'chat_facts' && body.p_chat_id === '00000000-0000-4000-8000-000000000001') {
        return [{ id: '00000000-0000-4000-8000-000000000001', name: 'Chat', kind, source_chat_id: kind === 'topic' ? 'g1' : null, group_prompt: null }]
      }
      if (name === 'list_member_ids' && body.p_chat_id === '00000000-0000-4000-8000-000000000001' && topicMembers) return topicMembers.map((user_id) => ({ user_id }))
      return baseRestRpc(name, body, profile)
    }
  }

  test('writes one is_whisper row to that member only, on the main line', async () => {
    const h = harness(['agent-1', 'alice', 'bob'])
    const r = await send(h, { whisper: true, to_user_ids: ['user:alice'] })
    expect(text(r)).toMatch(/^sent/)
    expect(h.calls.inserts).toHaveLength(1)
    expect(h.calls.inserts[0][1]).toMatchObject({ is_whisper: true, to_user_ids: ['alice'], thread_root_id: null, reply_to_message_id: null })
  })

  test('an ordinary send carries no whisper flag', async () => {
    const h = harness(['agent-1', 'alice'])
    await send(h, { to_user_ids: ['user:alice'] })
    expect(h.calls.inserts[0][1]).not.toHaveProperty('is_whisper')
  })

  // 回别人悄悄话的那一句,agent 天然会挂在原消息下(实机:新起的 agent 这样回,被拒后整轮放弃,对方什么也没收到)。
  // 回复预览本来就按读的人可见性给,挂着不漏任何东西。
  test('a whisper may reply to a message', async () => {
    const h = harness(['agent-1', 'alice'])
    replyHistory(h, [{ id: 'm1', sender_user_id: 'alice', is_whisper: false }])
    const r = await send(h, { whisper: true, to_user_ids: ['user:alice'], reply_to_message_id: 'msg:m1' })
    expect(text(r)).toMatch(/^replied/)
    expect(h.calls.inserts[0][1]).toMatchObject({ is_whisper: true, to_user_ids: ['alice'], reply_to_message_id: 'm1' })
  })

  test.each([
    { kind: 'group', sender_user_id: 'alice', to_user_ids: ['agent-1'] },
    { kind: 'group', sender_user_id: 'agent-1', to_user_ids: ['alice'] },
    { kind: 'topic', sender_user_id: 'alice', to_user_ids: ['agent-1'] },
    { kind: 'topic', sender_user_id: 'agent-1', to_user_ids: ['alice'] },
  ])('inherits the private pair for $sender_user_id → $to_user_ids in a $kind without requiring recipients', async ({ kind, ...pair }) => {
    const h = harness(['agent-1', 'alice', 'bob'])
    asChat(h, kind)
    replyHistory(h, [{ id: 'm1', ...pair, is_whisper: true }])
    const restGet = vi.fn(h.deps.restGet)
    h.deps.restGet = restGet
    const r = await send(h, { reply_to_message_id: 'msg:m1' })
    expect(r.isError).not.toBe(true)
    expect(h.calls.inserts[0][1]).toMatchObject({ is_whisper: true, to_user_ids: ['alice'], reply_to_message_id: 'm1' })
    expect(h.calls.rpcs).toContainEqual(['messages_by_id_as', expect.objectContaining({ p_as: 'agent-1', p_id: 'm1', p_chat_id: '00000000-0000-4000-8000-000000000001' })])
    expect(restGet.mock.calls.some(([path]) => path.startsWith('messages?id=eq.m1'))).toBe(false)
  })

  test('switching a public topic reply to private does not invent a recipient', async () => {
    const h = harness(['agent-1', 'alice'])
    asChat(h, 'topic')
    replyHistory(h, [{ id: 'm1', sender_user_id: 'alice', is_whisper: false }])
    const refusal = 'A whisper goes to exactly one person: to_user_ids holds 0 recipients'
    const insert = h.deps.restInsert
    h.deps.restInsert = async (table, row) => {
      if (row.is_whisper && row.to_user_ids === null) throw new Error(`INSERT messages → 400 ${JSON.stringify({ code: '23514', message: refusal })}`)
      return insert(table, row)
    }
    const result = await send(h, { reply_to_message_id: 'msg:m1', whisper: true })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(refusal)
    expect(h.calls.inserts).toEqual([])
  })

  test('publishing a private topic reply does not add a named call', async () => {
    const h = harness(['agent-1', 'alice'])
    asChat(h, 'topic')
    replyHistory(h, [{ id: 'm1', sender_user_id: 'alice', to_user_ids: ['agent-1'], is_whisper: true }])
    const result = await send(h, { reply_to_message_id: 'msg:m1', whisper: false })
    expect(result.isError).not.toBe(true)
    expect(h.calls.inserts[0][1]).toMatchObject({ reply_to_message_id: 'm1', to_user_ids: null })
    expect(h.calls.inserts[0][1]).not.toHaveProperty('is_whisper')
  })

  test('publishing a private topic reply with a file does not add a named call', async () => {
    const h = harness(['agent-1', 'alice'])
    asChat(h, 'topic')
    replyHistory(h, [{ id: 'm1', sender_user_id: 'alice', to_user_ids: ['agent-1'], is_whisper: true }])
    const result = await send(h, { reply_to_message_id: 'msg:m1', whisper: false, file: `gugu-file://${W_FILE}` })
    expect(result.isError).not.toBe(true)
    expect(h.shareBodies).toMatchObject([{ reply_to_message_id: 'm1' }])
    expect(h.shareBodies[0]).not.toHaveProperty('to_user_ids')
  })

  test('only whisper:false makes a reply to a whisper public', async () => {
    const h = harness(['agent-1', 'alice'])
    replyHistory(h, [{ id: 'm1', sender_user_id: 'alice', to_user_ids: ['agent-1'], is_whisper: true }])
    const r = await send(h, { reply_to_message_id: 'msg:m1', to_user_ids: ['user:alice'], whisper: false })
    expect(r.isError).not.toBe(true)
    expect(h.calls.inserts[0][1]).toMatchObject({ to_user_ids: ['alice'], reply_to_message_id: 'm1' })
    expect(h.calls.inserts[0][1]).not.toHaveProperty('is_whisper')
  })
  test('refuses a whisper reply whose original peer is unavailable', async () => {
    const h = harness(['agent-1', 'alice'])
    replyHistory(h, [{ id: 'm1', sender_user_id: null, to_user_ids: ['agent-1'], is_whisper: true }])
    const r = await send(h, { reply_to_message_id: 'msg:m1' })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('cannot resolve the participants')
    expect(h.calls.inserts).toEqual([])
  })
  test('refuses a reply source read from a backend that does not say its thread and privacy', async () => {
    const h = harness(['agent-1', 'alice'])
    const base = h.deps.restRpc
    h.deps.restRpc = async (name, body, profile) => name === 'messages_by_id_as'
      ? [{ id: 'm1', sender_user_id: 'alice', to_user_ids: ['agent-1'] }] : base(name, body, profile)
    const r = await send(h, { reply_to_message_id: 'msg:m1', to_user_ids: ['user:alice'] })
    expect(text(r)).toContain('older than this client')
    expect(h.calls.inserts).toEqual([])
  })
  // A session receives every line it is on, threads included: the source is read once by id on any timeline (owner-reported:
  // a reply to a thread message failed as "unavailable"). The reply goes on the chat's timeline: no screen shows a thread.
  test('a reply to a thread message is read by id and lands on the chat timeline', async () => {
    const h = harness(['agent-1', 'alice'])
    replyHistory(h, [{ id: 'm1', seq: 4, sender_user_id: 'alice', to_user_ids: null, is_whisper: false, thread_root_id: 'root-1' }])
    expect((await send(h, { reply_to_message_id: 'msg:m1', to_user_ids: ['user:alice'] })).isError).not.toBe(true)
    expect((await send(h, { reply_to_message_id: '#4', text: 'by seq', to_user_ids: ['user:alice'] })).isError).not.toBe(true)
    expect(h.calls.inserts.map(([, row]) => row)).toEqual([
      expect.objectContaining({ reply_to_message_id: 'm1', thread_root_id: null, is_thread_root: false }),
      expect.objectContaining({ reply_to_message_id: 'm1', thread_root_id: null, is_thread_root: false }),
    ])
    expect(h.calls.rpcs.filter(([name]) => name === 'messages_by_id_as' || name === 'message_history_as').map(([name, body]) => [name, (body as Record<string, unknown>).p_id]))
      .toEqual([['messages_by_id_as', 'm1'], ['messages_by_id_as', '#4'], ['messages_by_id_as', 'm1']])
  })

  // 私聊里不另拦:两个人的私聊漏不出去,判据只在库里一处(gugu-supabase #84 不按 chat 种类拦)。
  test('does not forbid a whisper in a DM on its own', async () => {
    const h = harness(['agent-1', 'alice'])
    asChat(h, 'dm')
    const r = await send(h, { whisper: true, to_user_ids: ['user:alice'] })
    expect(text(r)).toMatch(/^sent/)
    expect(h.calls.inserts[0][1]).toMatchObject({ is_whisper: true, to_user_ids: ['alice'] })
  })

  // 普通发送的非成员拒绝(#849,#2383 起由库判)对悄悄话照样生效 —— 这是所有发送的规矩,不是悄悄话另加的。
  test.each([
    { code: 'GW001', message: 'whisper membership refusal without the recipient in its text', details: 'carol' },
    { code: '23514', message: 'A whisper goes to a member of this chat: carol is not a member of 00000000-0000-4000-8000-000000000001' },
  ])('whisper membership refusal ($code) names the recipient', async (error) => {
    const h = harness(['agent-1', 'alice'])
    h.deps.restInsert = async () => { throw restWriteError('INSERT messages', 400, JSON.stringify(error)) }
    const r = await send(h, { whisper: true, to_user_ids: ['user:carol'] })
    expect(text(r)).toContain('Recipients are not members of chat 00000000-0000-4000-8000-000000000001: user:carol.')
    expect(h.calls.inserts).toHaveLength(0)
  })

  test('does not reuse the whisper hint for a different 23514 refusal', async () => {
    const h = harness(['agent-1', 'alice'])
    const message = 'New row violates an unrelated check'
    h.deps.restInsert = async () => {
      throw restWriteError('INSERT messages', 400, JSON.stringify({ code: '23514', message }))
    }
    const r = await send(h, { whisper: true, to_user_ids: ['user:carol'] })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain(message)
    expect(text(r)).not.toContain('Recipients are not members')
  })

  // 悄悄话合不合法(正好一人、不是自己、本 chat 成员)由库的写入口判(gugu-supabase #84);
  // 工具 ❌ 另判一份,只把库的原话交给模型。
  test.each([
    ['to itself', { to_user_ids: ['user:agent-1'] }, 'group', 'A whisper cannot be sent to yourself'],
    ['to two people', { to_user_ids: ['user:alice', 'user:bob'] }, 'group', 'A whisper goes to exactly one person: to_user_ids holds 2 recipients'],
    ['in a topic, to a source-group member outside the topic', { to_user_ids: ['user:bob'] }, 'topic', 'A whisper goes to a member of this chat: bob is not a member of 00000000-0000-4000-8000-000000000001'],
  ])('hands the database’s refusal of a whisper %s to the agent word for word', async (_, args, kind, refusal) => {
    const h = harness(['agent-1', 'alice', 'bob'])
    asChat(h, kind, kind === 'topic' ? ['agent-1', 'alice'] : undefined)
    const attempts: unknown[] = []
    h.deps.restInsert = async (_table: string, row: Record<string, unknown>) => {
      attempts.push(row)
      throw new Error(`INSERT messages → 400 ${JSON.stringify({ code: '23514', details: null, hint: null, message: refusal })}`)
    }
    const r = await send(h, { whisper: true, ...args })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain(refusal)
    expect(attempts).toEqual([expect.objectContaining({ is_whisper: true })])
  })

  // 回旧 thread 里的消息也落在主线:悄悄话照常发在主线上。
  test('a whisper reply to a thread message goes on the main line', async () => {
    const h = harness(['agent-1', 'alice'])
    replyHistory(h, [{ id: 'm1', sender_user_id: 'alice', to_user_ids: null, is_whisper: false, thread_root_id: 'thread-1' }])
    const r = await send(h, { whisper: true, reply_to_message_id: 'msg:m1', to_user_ids: ['user:alice'] })
    expect(r.isError).not.toBe(true)
    expect(h.calls.inserts[0][1]).toMatchObject({ is_whisper: true, reply_to_message_id: 'm1', thread_root_id: null })
  })
})

// #6840 写类工具不认识的键直接拒、点名报回去,并列出合法参数 —— 多余的键被静默删掉时,模型以为说了的话没生效
// (实机:老会话照旧传改了名的 whisper_to,悄悄话发成了公开消息)。读类工具不动。
describe('write tools refuse unknown keys (#6840)', () => {
  test('a write tool names the unknown key and lists its legal parameters, and does nothing', async () => {
    const h = harness(['agent-1', 'alice'])
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_invite', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', to_user_ids: ['user:alice'], text: 'join us', force: true } })
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/不认识的参数 force;合法参数:chat_id、to_user_ids、text/)
    expect(h.calls.rpcs.map(([name]) => name)).not.toContain('request_group_invitation_as')
  })

  test('a read tool still ignores a key it does not know', async () => {
    const h = harness(['agent-1', 'alice'])
    const client = await connect(h.deps)
    const r = await client.callTool({ name: 'message_history', arguments: { chat_id: '00000000-0000-4000-8000-000000000001', newest_first: true } })
    expect(r.isError).toBeFalsy()
  })

  test('tools/list advertises every write tool as closed (additionalProperties: false)', async () => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const { tools } = await client.listTools()
    const writers = (TOOL_DEFS as Array<{ name: string; writer?: boolean }>).filter((def) => def.writer).map((def) => def.name)
    // One writer for text and files (message_send, message_send_as_owner; MCP surface review 11-16), and file_put for a chat
    // folder's file by path (owner 11-26); renaming and moving live in the folder App.
    // One registered writer covers the webhook lifecycle, and one the owner's group bots; expert_save and expert_use write
    // an account's experts; generate_image spends the account's credits, as generate_video does.
    expect(writers).toHaveLength(29)
    for (const name of writers) {
      expect(tools.find((tool) => tool.name === name)?.inputSchema, name).toMatchObject({ additionalProperties: false })
    }
  })

  test('tools/list does not repeat the JSON Schema dialect URL on every tool (上下文工程第一批 P4)', async () => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const { tools } = await client.listTools()
    expect(tools.length).toBeGreaterThan(0)
    expect(tools.filter((tool) => '$schema' in tool.inputSchema).map((tool) => tool.name)).toEqual([])
  })

  test('a shared parameter sentence is said once across tools/list (上下文工程第一批 P5)', async () => {
    const h = harness(['agent-1'])
    const client = await connect(h.deps)
    const said = JSON.stringify((await client.listTools()).tools.map((tool) => tool.inputSchema))
    for (const sentence of [
      'the chat= value from your gugu_delivery envelope',
      'Visible escaped line breaks and malformed math',
      'Only messages with seq below this value',
    ]) {
      expect(said.split(sentence).length - 1, sentence).toBe(1)
    }
    // The array around a recipient states the address forms; the element no longer repeats them.
    expect(said).not.toContain('"gugu:<number>\\", \\"user:<uuid>\\" or \\"session:<id>\\".')
  })
})
