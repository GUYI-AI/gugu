// 群文件夹 App 给 agent 的文件夹工具(群文件夹工具搬进 App,2026-10-11):
// list / edit(改名、移动)/ delete / rules(文件夹规则:读、换),经 catalog 叫 workspace__<tool>。每个工具只用 gugu.files 和 Node 自带的模块;
// 交来的群、交来的文件在网关按调用的 agent 本人核过,所以每个 chat_id / file 都必须标 format、标在顶层(方案 R5,
// PR-1 评审第 3 条)。程序的 gugu 换成假的,跑的是真的 tools.js / folder.mjs。父提交上没有 folder.mjs,这些格全红。
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { serveTools, toolsOf } from '../../../../apps/desktop/src/session/app-runtime/tools-host'
import { WORKSPACE_OWNER_TIME_ZONE_META_KEY } from '../../../../apps/desktop/src/session/shared/extensions/app-runtime-protocol'
import { HANDED_CHAT_FORMAT, handedIds } from '../../../../apps/desktop/electron/session/main/core/apps/app-programs'
import { savedFileName } from '../../../../apps/desktop/src/session/shared/extensions/app-runtime-protocol'
import { guguLink, linkTargetOf } from '@gugu/core/shared/ui/guguLink'

const appDir = resolve(__dirname, '../../../../apps/desktop/preinstalled-apps/workspace')
type Tool = { description: string; inputSchema: { type: string; required?: string[]; properties: Record<string, Record<string, unknown>> }; run: (args: Record<string, unknown>, call?: { agent?: string; ownerTimeZone?: string }) => Promise<unknown> }
const tools = async () => (await import(/* @vite-ignore */ resolve(appDir, 'tools.js'))) as Record<string, Tool>

const CHAT = '33333333-3333-4333-8333-333333333333'
const DOC = '0d000000-0000-4000-8000-000000000001'
const SHEET = '0d000000-0000-4000-8000-000000000002'
const PDF = '0d000000-0000-4000-8000-000000000003'
const by = { id: 'user:22222222-2222-4222-8222-222222222222', name: 'Kip', kind: 'agent' }
const entry = (id: string, name: string, type: string, more: Record<string, unknown> = {}) => {
  const file = {
    id, chat: CHAT, name, type, contentType: type === 'json' ? 'application/json' : type === 'binary' ? 'application/pdf' : 'text/markdown',
    size: 10, createdBy: by, createdAt: '2026-10-10T16:00:00Z', updatedAt: '2026-10-11T00:00:00Z', sourceMessageIds: [], ...more,
  }
  return { ...file, savedName: savedFileName(file) }
}
const ENTRIES: ReturnType<typeof entry>[] = []
/** The agents calling, as the gateway stamps them (`_meta['gugu/agent']`); each saves under its own folder. */
const AGENT = 'user:0a000000-0000-4000-8000-0000000000a1'

let texts: Record<string, string>
const calls: unknown[][] = []
const closed: string[] = []
// As an App sees a refusal: its code and, where it says which one, `detail.reason` (bridge-protocol.ts `ErrorDetail`).
const coded = (code: string, message: string, reason?: string) => Object.assign(new Error(message), { code, ...(reason ? { detail: { reason } } : {}) })

function handle(id: string) {
  const e = ENTRIES.find((candidate) => candidate.id === id)
  if (!e) throw coded('not-found', 'No such file in a chat you are in')
  const close = () => closed.push(id)
  if (e.type === 'binary') return { entry: e, type: 'binary', blob: async () => new Blob([new Uint8Array([1, 2, 3])]), close }
  return {
    entry: e,
    type: e.type,
    get text() { return texts[id]! },
    edit(old: string, next: string) {
      calls.push(['edit', id, old, next])
      const at = texts[id]!.indexOf(old)
      if (at < 0) throw coded('content-changed', 'old is not in the file (it changed, or it does not match exactly)', 'old-not-found')
      if (texts[id]!.indexOf(old, at + 1) >= 0) throw coded('ambiguous', 'old matches more than once; include more context', 'old-matches-many')
      texts[id] = texts[id]!.slice(0, at) + next + texts[id]!.slice(at + old.length)
    },
    close,
  }
}

beforeEach(() => {
  ENTRIES.splice(0, ENTRIES.length, entry(DOC, 'notes [v2].md', 'text'), entry(SHEET, 'prices.json', 'json'), entry(PDF, 'deck.pdf', 'binary'))
  texts = { [DOC]: '# Notes\n\n## One\nfirst\n\n## Two\nsecond\n', [SHEET]: '{\n  "widget": 12\n}' }
  calls.length = 0
  closed.length = 0
  vi.stubGlobal('gugu', {
    linkTo: async (args: Record<string, unknown>) => guguLink(linkTargetOf(args, { id: 'workspace', contributes: { tabs: [{ name: 'main' }] } })),
    files: {
    viewPreferences: vi.fn(async () => ({ showAppData: false })),
      list: async (place: unknown) => (calls.push(['list', place]), ENTRIES),
      open: async (ref: { id: string }, options?: unknown) => (calls.push(['open', ref, options ?? {}]), handle(ref.id)),
      upload: async (place: unknown, file: File, options: unknown) => {
        calls.push(['upload', place, file.name, file.type, await file.text(), options])
        const binary = file.name.endsWith('.bin')
        return [entry('0d000000-0000-4000-8000-00000000000a', file.name, binary ? 'binary' : 'text', binary ? { contentType: 'application/octet-stream' } : {})]
      },
      rename: async (ref: unknown, name: string) => (calls.push(['rename', ref, name]), entry(DOC, name, 'text')),
      remove: async (ref: unknown) => calls.push(['remove', ref]),
    },
  })
})

describe('the folder\'s tools as tools.js gives them', () => {
  // R5 / PR-1 评审第 3 条:没标 format 的 chat_id / item_id 让程序退回人的身份(#6492 的泄漏形状)。标在顶层才算数。
  test('every chat_id is a handed chat and every file a handed file, on the tool\'s own parameters — never nested', async () => {
    const all = await tools()
    expect(Object.keys(all).sort()).toEqual(['delete', 'edit', 'list', 'rules'])
    const nested = (schema: unknown): string[] => {
      if (!schema || typeof schema !== 'object') return []
      const props = (schema as { properties?: Record<string, unknown>; items?: unknown }).properties ?? {}
      return [
        ...Object.keys(props).filter((key) => key === 'chat_id' || key === 'file' || key === 'item_id'),
        ...Object.values(props).flatMap(nested),
        ...nested((schema as { items?: unknown }).items),
      ]
    }
    for (const [name, tool] of Object.entries(all)) {
      const props = tool.inputSchema.properties
      expect(tool.inputSchema.type, name).toBe('object')
      expect('chat_id' in props || 'file' in props, `${name} names its chat or file`).toBe(true)
      expect('item_id' in props || 'item_ids' in props, `${name} names a file by its link (file), as every tool does`).toBe(false)
      if (props.chat_id) expect(props.chat_id, name).toMatchObject({ type: 'string', format: 'gugu-chat' })
      if (props.file) expect(props.file, name).toMatchObject({ type: 'string', format: 'gugu-file' })
      // edit and delete take file or files (one of them, checked in run); every other tool requires its own.
      if (props.files) expect(props.files, name).toMatchObject({ type: 'array', items: { type: 'string', format: 'gugu-file' } })
      else expect(tool.inputSchema.required, name).toContain(props.chat_id ? 'chat_id' : 'file')
      for (const [key, value] of Object.entries(props)) expect(nested(value), `${name}.${key} hides a chat or a file inside`).toEqual([])
    }
  })

  test('list: newest first as the folder gives them, with counts, a window, names filtered, links whole', async () => {
    const { list } = await tools()
    const all = (await list!.run({ chat_id: CHAT }, { ownerTimeZone: 'Asia/Shanghai' })) as Record<string, unknown> & { items: Record<string, unknown>[] }
    expect(calls[0]).toEqual(['list', { chat: CHAT }])
    expect(all).toMatchObject({ chat_id: CHAT, documents: 2, files: 1, total: 3, rows: '1-3', next: null })
    expect(all.items[0]).toEqual({
      file: `gugu-file://${DOC}`, name: 'notes [v2].md', path: undefined, metadata: {}, type: 'text', size: 10, by, created_at: '2026-10-11T00:00:00+08:00', updated_at: '2026-10-11T08:00:00+08:00',
    })
    expect(await list!.run({ chat_id: CHAT, rows: '2' })).toMatchObject({ total: 3, rows: '1-2', next: '3-4' })
    expect(await list!.run({ chat_id: CHAT, rows: '3-4' })).toMatchObject({ rows: '3-3', next: null })
    expect(((await list!.run({ chat_id: CHAT, kind: 'file' })) as { items: { file: string }[] }).items.map((item) => item.file)).toEqual([`gugu-file://${PDF}`])
    expect(((await list!.run({ chat_id: CHAT, kind: 'document', name: 'PRICE' })) as { items: { file: string }[] }).items.map((item) => item.file)).toEqual([`gugu-file://${SHEET}`])
    await expect(list!.run({ chat_id: CHAT, rows: 'all' })).rejects.toThrow(/rows takes "20" or "21-40"/)
    // A file that refuses every change says so; a writable one carries no read_only at all (the DOC row above).
    ENTRIES[2] = entry(PDF, 'deck.pdf', 'binary', { readOnly: true })
    expect(((await list!.run({ chat_id: CHAT, kind: 'file' })) as { items: Record<string, unknown>[] }).items[0]).toMatchObject({ file: `gugu-file://${PDF}`, read_only: true })
  })

  test('the Files program formats stored times from its host stamp, never a tool argument', async () => {
    ENTRIES[0] = entry(DOC, 'notes.md', 'text', { createdAt: '2026-03-08T06:59:59.999999Z', updatedAt: '2026-03-08T07:00:00.123456Z' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const server = await serveTools(toolsOf(await tools(), 'workspace/tools.js'), serverTransport, { name: 'files', version: '1' })
    const client = new Client({ name: 'file-timestamp-tool', version: '1' })
    await client.connect(clientTransport)
    try {
      const result = await client.callTool({ name: 'list', arguments: { chat_id: CHAT, ownerTimeZone: 'Asia/Shanghai' },
        _meta: { [WORKSPACE_OWNER_TIME_ZONE_META_KEY]: 'America/New_York' } })
      expect(result.isError).not.toBe(true)
      expect(result.content).toEqual([expect.objectContaining({ type: 'text',
        text: expect.stringContaining('"created_at":"2026-03-08T01:59:59.999999-05:00","updated_at":"2026-03-08T03:00:00.123456-04:00"') })])
      expect(ENTRIES[0]).toMatchObject({ createdAt: '2026-03-08T06:59:59.999999Z', updatedAt: '2026-03-08T07:00:00.123456Z' })
    } finally {
      await client.close()
      await server.close()
    }
  })

  // chat_id 的说明请 agent 给「the number people see」:agent 照着传 JSON 数字 211178(A/B 10-12)。那个数要在网关里变成
  // 文字 —— 交出、按 agent 本人核、换成群 id;在程序里才转,就绕开了核(PR-2 评审 605898b,#6492 的泄漏形状)。
  // 真的 handedIds + 这个 App 真的 schema;list 用 folder.mjs 的 chatOf,只收文字。
  test('chat_id: the gateway hands a JSON number as its text, checked as the agent; the program takes text only, anything else refused saying what it takes', async () => {
    const { list } = await tools()
    for (const tool of [list!]) {
      expect(handedIds(tool as never, { chat_id: 211178 }, HANDED_CHAT_FORMAT)).toEqual(['211178'])
      expect(handedIds(tool as never, { chat_id: '211178' }, HANDED_CHAT_FORMAT)).toEqual(['211178'])
      expect(handedIds(tool as never, { chat_id: CHAT }, HANDED_CHAT_FORMAT)).toEqual([CHAT])
      // Not a whole positive number: named nothing, handed nothing — the program's own check below refuses it.
      for (const bad of [1.5, -3, 0, Number.NaN, Number.MAX_SAFE_INTEGER + 2, true, null]) expect(handedIds(tool as never, { chat_id: bad }, HANDED_CHAT_FORMAT)).toEqual([])
    }
    // Text reaches the folder as given.
    await list!.run({ chat_id: '211178' })
    expect(calls.map((call) => call.slice(0, 2))).toEqual([['list', { chat: '211178' }]])
    // Not text — a number the gateway did not hand included — refused before the folder is asked.
    const refused = /^chat_id is a chat's id or the number people see \(its 咕咕号\), not /
    for (const bad of [211178, 1.5, -3, 0, Number.NaN, '', null, undefined, true, { chat: CHAT }]) {
      await expect(list!.run({ chat_id: bad })).rejects.toThrow(refused)
    }
    await expect(list!.run({ chat_id: -3 })).rejects.toThrow(/, not -3$/)
    expect(calls).toHaveLength(1)
  })

  // Content goes in with file_put (a file on this computer, replacing the file downloaded): edit renames and moves, and
  // says where a content change goes instead; read_only is fixed when a file is made.
  test('edit: name renames it; old/new or path is not edit\'s any more and says file_put, before the folder is asked', async () => {
    const { edit } = await tools()
    expect(await edit!.run({ file: DOC, name: ' plan.md ' })).toMatchObject({ renamed: { file: `gugu-file://${DOC}`, name: 'plan.md' } })
    expect(calls.at(-1)).toEqual(['rename', { id: DOC }, 'plan.md'])
    const asked = calls.length
    for (const args of [{ old: '## Two', new: '## Second' }, { path: '/tmp/deck-v2.pdf' }]) {
      await expect(edit!.run({ file: DOC, ...args })).rejects.toThrow(/^edit renames and moves only\. To change what is in a file: download_file, change your copy, then file_put it back/)
    }
    await expect(edit!.run({ file: DOC, name: 'plan.md', read_only: false })).rejects.toThrow(/^read_only is fixed when a file is made and never changes\. For a writable copy of a read-only file: download_file, then file_put your copy as a new file$/)
    expect(calls).toHaveLength(asked)
    const params = Object.keys(edit!.inputSchema.properties).sort()
    expect(params).toEqual(['file', 'files', 'folder', 'name'])
  })

  test('delete: the file, by its link', async () => {
    const { delete: remove } = await tools()
    expect(await remove!.run({ file: PDF })).toEqual({ deleted: `gugu-file://${PDF}` })
    expect(calls.at(-1)).toEqual(['remove', { id: PDF }])
  })
})

// 子文件夹 (gugu-supabase 20261016012659): the tools take a folder and say where each file is. Every case here is red on
// the parent commit (no folder, no path, no mkdir/move).
describe('the tools and subfolders', () => {
  const BOX = '0d000000-0000-4000-8000-0000000000f1'
  beforeEach(() => {
    ENTRIES.splice(0, ENTRIES.length,
      entry(BOX, '合同', 'folder', { path: '合同', parentId: null }),
      entry(PDF, 'deck.pdf', 'binary', { path: '合同/deck.pdf', parentId: BOX }),
      entry(DOC, 'notes.md', 'text', { path: 'notes.md', parentId: null }))
    const files = (globalThis as unknown as { gugu: { files: Record<string, unknown> } }).gugu.files
    files.mkdir = async (target: { path: string }) => (calls.push(['mkdir', target]), entry(BOX, target.path.split('/').at(-1)!, 'folder', { path: target.path }))
    files.move = async (ref: { id: string }, to: { folder: string; name?: string }) => {
      calls.push(['move', ref, to])
      if (to.name === 'taken.md') throw coded('name-taken', 'workspace_name_taken: taken.md already exists in this folder')
      const path = [to.folder, to.name].filter(Boolean).join('/')
      return entry(ref.id, to.name ?? 'notes.md', 'text', { path })
    }
    files.open = async (ref: { id: string }, options?: unknown) => {
      calls.push(['open', ref, options ?? {}])
      if (ref.id === BOX) throw coded('invalid', '合同 is a folder: what is in it is listed with files.list({ chat, folder })', 'folder')
      return handle(ref.id)
    }
  })

  test('list says each path, counts folders, and with folder asks for that folder only', async () => {
    const { list } = await tools()
    const all = (await list.run({ chat_id: CHAT })) as { documents: number; files: number; folders: number; items: { path: string; type: string }[] }
    expect(all).toMatchObject({ documents: 1, files: 1, folders: 1 })
    expect(all.items.map((row) => [row.path, row.type])).toEqual([['合同', 'folder'], ['合同/deck.pdf', 'binary'], ['notes.md', 'text']])
    // Every row, a folder too, is named by its link: what edit and delete take.
    expect((all.items as { file?: string }[]).map((row) => row.file)).toEqual([`gugu-file://${BOX}`, `gugu-file://${PDF}`, `gugu-file://${DOC}`])
    expect(calls.at(-1)).toEqual(['list', { chat: CHAT }])
    await list.run({ chat_id: CHAT, folder: '合同' })
    expect(calls.at(-1)).toEqual(['list', { chat: CHAT, folder: '合同' }])
    expect(((await list.run({ chat_id: CHAT, kind: 'folder' })) as { items: { name: string }[] }).items.map((row) => row.name)).toEqual(['合同'])
    await expect(list.run({ chat_id: CHAT, folder: 3 })).rejects.toThrow(/folder is a folder's path/)
  })

  test('edit\'s folder moves it (as file_put and message_send name a folder: a path from the top, "" the top); name only renames', async () => {
    const { edit } = await tools()
    expect(await edit.run({ file: DOC, folder: '合同/2026' })).toMatchObject({ moved: { file: `gugu-file://${DOC}`, name: 'notes.md' } })
    expect(calls.at(-1)).toEqual(['move', { id: DOC }, { folder: '合同/2026' }])
    // Moved and renamed at once.
    await edit.run({ file: DOC, folder: '合同', name: 'n2.md' })
    expect(calls.at(-1)).toEqual(['move', { id: DOC }, { folder: '合同', name: 'n2.md' }])
    await edit.run({ file: DOC, folder: '' })
    expect(calls.at(-1)).toEqual(['move', { id: DOC }, { folder: '' }])
    await expect(edit.run({ file: DOC, folder: '合同', name: 'taken.md' })).rejects.toThrow(/already has a file of that name/)
    // The place is never in the name.
    const asked = calls.length
    await expect(edit.run({ file: DOC, name: '合同/notes.md' })).rejects.toThrow(/^name is the new name alone; where it goes is folder/)
    await expect(edit.run({ file: DOC })).rejects.toThrow(/^give name \(rename\), folder \(move\), or both/)
    expect(calls).toHaveLength(asked)
    // Control: a name alone renames in place, as before.
    await edit.run({ file: DOC, name: 'plain.md' })
    expect(calls.at(-1)).toEqual(['rename', { id: DOC }, 'plain.md'])
  })

})

// ws-batch(owner 11-05 msg:7d3bb92c):一组 id 挪进同一个文件夹 / 一起删;list 一次存下整份筛选结果。
describe('several files at once: files, and list save', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, at) => `0d000000-0000-4000-8000-${String(at).padStart(12, '0')}`)
  let files: Record<string, unknown>
  beforeEach(() => {
    files = (globalThis as unknown as { gugu: { files: Record<string, unknown> } }).gugu.files
    files.move = async (ref: { id: string }, to: { folder: string; name?: string }) => {
      calls.push(['move', ref, to])
      if (ref.id === ids(3)[2]) throw coded('name-taken', 'workspace_name_taken: already exists in this folder')
      return entry(ref.id, 'x.png', 'binary', { path: `${to.folder}/x.png` })
    }
  })

  test('edit files with a folder moves them one by one, stopping at the first refusal and saying where', async () => {
    const { edit } = await tools()
    const [a, b, c, d] = ids(4)
    expect(await edit.run({ files: [a, b], folder: '证据/2026-10-30' })).toEqual({ moved: 2 })
    expect(calls).toEqual([['move', { id: a }, { folder: '证据/2026-10-30' }], ['move', { id: b }, { folder: '证据/2026-10-30' }]])
    calls.length = 0
    expect(await edit.run({ files: [a, b, c, d], folder: '证据' })).toEqual({ moved: 2, stopped_at: { file: `gugu-file://${c}`, error: expect.stringMatching(/already has a file of that name/) } })
    expect(calls.map((call) => (call[1] as { id: string }).id)).toEqual([a, b, c])
  })

  test('files: one of file or files, at most 200, and in edit only with folder', async () => {
    const { edit, delete: remove } = await tools()
    for (const args of [{ files: ids(2), folder: '证据', name: 'x.png' }, { files: ids(2), name: 'x.png' }]) {
      await expect(edit.run(args)).rejects.toThrow(/files goes with folder alone/)
    }
    await expect(edit.run({ file: DOC, files: ids(1), folder: '证据' })).rejects.toThrow(/give file \(one\) or files/)
    await expect(remove.run({})).rejects.toThrow(/give file \(one\) or files/)
    await expect(edit.run({ files: ids(201), folder: '证据' })).rejects.toThrow(/at most 200/)
    await expect(remove.run({ files: [] })).rejects.toThrow(/at least one/)
    expect(calls).toEqual([])
  })

  test('delete item_ids asks once whether each may be deleted: one refused, none deleted and those named; else one by one', async () => {
    const { delete: remove } = await tools()
    const [a, b, c] = ids(3)
    const mine = new Set([a, c])
    files.canDelete = async (refs: { id: string }[]) => (calls.push(['canDelete', refs]), refs.map((ref) => mine.has(ref.id)))
    await expect(remove.run({ files: [a, b, c] })).rejects.toThrow(new RegExp(`^nothing was deleted: you may not delete gugu-file://${b} `))
    expect(calls).toEqual([['canDelete', [{ id: a }, { id: b }, { id: c }]]])
    calls.length = 0
    expect(await remove.run({ files: [a, c] })).toEqual({ deleted: 2 })
    expect(calls).toEqual([['canDelete', [{ id: a }, { id: c }]], ['remove', { id: a }], ['remove', { id: c }]])
  })

  test('list: the agent can recover from rows "all" by saving every match without rows', async () => {
    ENTRIES.splice(0, ENTRIES.length, ...ids(41).map((id, at) => entry(id, `shot-${at}.png`, 'binary')))
    const [local, remote] = InMemoryTransport.createLinkedPair()
    const server = await serveTools(toolsOf(await tools(), 'workspace/tools.js'), remote, { name: 'files', version: '1' })
    const client = new Client({ name: 'list-test', version: '1' })
    await client.connect(local)
    try {
      const list = (args: Record<string, unknown>) => client.callTool({ name: 'list', arguments: { chat_id: CHAT, ...args }, _meta: { 'gugu/agent': AGENT } })
      const help = (await client.listTools()).tools.find(tool => tool.name === 'list')!.inputSchema.properties
      expect.soft(help).toMatchObject({ rows: { description: expect.stringMatching(/save: true.*omit rows/i) } })
      const refused = await list({ rows: 'all', save: true })
      expect(refused.isError).toBe(true)
      expect.soft(refused.content).toEqual([{ type: 'text', text: expect.stringMatching(/^rows .*"all".*save: true.*omit rows/i) }])
      expect(calls).toEqual([])
      const read = async (args: Record<string, unknown>) => {
        const result = await list(args)
        expect(result.isError).not.toBe(true)
        return JSON.parse((result.content as { text: string }[])[0]!.text)
      }
      expect(await read({})).toMatchObject({ rows: '1-20', next: '21-40' })
      expect(await read({ rows: '21-40' })).toMatchObject({ rows: '21-40', next: '41-60' })
      const saved = await read({ save: true })
      expect(saved).toEqual({ chat_id: CHAT, total: 41, saved_to: expect.any(String) })
      expect(JSON.parse(readFileSync(saved.saved_to, 'utf8')).map((row: { file: string }) => row.file)).toEqual(ids(41).map(id => `gugu-file://${id}`))
    } finally {
      await client.close()
      await server.close()
    }
  })

  test('list save: every matching row, no window, as JSON in the agent\'s own folder on this computer; the answer is its path and count', async () => {
    const { list } = await tools()
    ENTRIES.splice(0, ENTRIES.length, ...ids(45).map((id, at) => entry(id, `shot-${at}.png`, 'binary')), entry(DOC, 'notes.md', 'text'))
    const answer = (await list.run({ chat_id: CHAT, kind: 'file', rows: '1-5', save: true }, { agent: AGENT, ownerTimeZone: 'Asia/Shanghai' })) as { total: number; saved_to: string }
    expect(answer).toEqual({ chat_id: CHAT, total: 45, saved_to: join(tmpdir(), 'gugu-workspace', AGENT.slice('user:'.length), CHAT, 'list.json') })
    const saved = JSON.parse(readFileSync(answer.saved_to, 'utf8')) as { file: string; by: unknown; updated_at: string }[]
    expect(saved.map((row) => row.file)).toEqual(ids(45).map((id) => `gugu-file://${id}`))
    expect(saved[0]).toMatchObject({ by, created_at: '2026-10-11T00:00:00+08:00', updated_at: '2026-10-11T08:00:00+08:00' })
    await expect(list.run({ chat_id: CHAT, save: true })).rejects.toThrow(/^list: only an agent saves/)
  })
})

describe('rules: a chat folder\'s rules, read and replaced', () => {
  const RULES = 'match "/contracts/**" { deny delete }'
  let saved: { chat: string; rules: string; revision: number; updatedAt: string | null; canEdit: boolean }
  beforeEach(() => {
    saved = { chat: CHAT, rules: RULES, revision: 3, updatedAt: '2026-12-05T00:00:00Z', canEdit: true }
    const files = (globalThis as unknown as { gugu: { files: Record<string, unknown> } }).gugu.files
    files.rules = async (place: unknown) => (calls.push(['rules', place]), saved)
    files.setRules = async (place: unknown, text: string, options: { revision?: number }) => {
      calls.push(['setRules', place, text, options])
      if (text.includes('allow')) throw Object.assign(new Error('Folder rules, line 1, column 14: expected a statement: deny <operations> …'), { code: 'invalid', detail: { reason: 'rules-syntax', line: 1, column: 14 } })
      if (options.revision !== undefined && options.revision !== saved.revision) throw coded('content-changed', 'The folder rules changed since revision 2 was read (now 3); read them again')
      saved = { ...saved, rules: text, revision: saved.revision + 1 }
      return saved
    }
  })

  test('left without rules it reads: the text, its revision, whether this agent may change it', async () => {
    const { rules } = await tools()
    expect(await rules!.run({ chat_id: CHAT })).toEqual({ chat_id: CHAT, rules: RULES, revision: 3, can_edit: true, updated_at: '2026-12-05T00:00:00Z' })
    expect(calls).toEqual([['rules', { chat: CHAT }]])
    await expect(rules!.run({ chat_id: CHAT, revision: 3 })).rejects.toThrow('revision goes with rules: the text to save')
    await expect(rules!.run({ chat_id: 211178 })).rejects.toThrow(/^chat_id is a chat's id or the number people see/)
  })

  test('with rules it replaces the whole text, at the revision read; "" ends them', async () => {
    const { rules } = await tools()
    const next = 'match "/**" { deny create if size > 1000000 }'
    expect(await rules!.run({ chat_id: CHAT, rules: next, revision: 3 })).toEqual({ chat_id: CHAT, saved: true, rules: next, revision: 4, can_edit: true, updated_at: '2026-12-05T00:00:00Z' })
    expect(calls).toEqual([['setRules', { chat: CHAT }, next, { revision: 3 }]])
    expect(await rules!.run({ chat_id: CHAT, rules: '' })).toMatchObject({ saved: true, rules: '', revision: 5 })
    expect(calls[1]).toEqual(['setRules', { chat: CHAT }, '', {}])
    await expect(rules!.run({ chat_id: CHAT, rules: ['deny delete'] })).rejects.toThrow('rules is the whole text of the rules; "" ends them')
  })

  test('rules changed by someone else since they were read are not overwritten; text that does not parse says where', async () => {
    const { rules } = await tools()
    await expect(rules!.run({ chat_id: CHAT, rules: RULES, revision: 2 })).rejects.toThrow(/^the rules changed since that revision, and nothing was saved: read them again/)
    await expect(rules!.run({ chat_id: CHAT, rules: 'match "/a" { allow create }' })).rejects.toThrow(/^Folder rules, line 1, column 14: expected a statement/)
    expect(saved).toMatchObject({ rules: RULES, revision: 3 })
  })

  test('the description teaches the language within what a tool description may hold', async () => {
    const { rules } = await tools()
    expect(rules!.description.length).toBeLessThanOrEqual(2048)
    for (const word of ['match "/contracts/**"', 'deny create, rename if', 'unless', 'create (', 'delete (', 'actor.role', 'r"regex"', '/附件']) expect(rules!.description, word).toContain(word)
  })

  test('a rename, a move or a delete a rule refuses says which statement, and where the rules are read', async () => {
    const { edit, delete: remove } = await tools()
    const refusal = () => Object.assign(new Error('A folder rule of this chat does not allow taking /contracts/a.pdf away. The rule (line 1, in match "/contracts/**"): deny delete. Read the chat\'s folder rules to see what is allowed here.'),
      { code: 'denied', detail: { reason: 'folder-rule', op: 'delete', path: '/contracts/a.pdf', match: '/contracts/**', line: 1, rule: 'deny delete' } })
    const files = (globalThis as unknown as { gugu: { files: Record<string, unknown> } }).gugu.files
    files.remove = async () => { throw refusal() }
    files.move = async () => { throw refusal() }
    const said = /The rule \(line 1, in match "\/contracts\/\*\*"\): deny delete\. .* — workspace__rules reads them\.$/
    await expect(remove!.run({ file: PDF })).rejects.toThrow(said)
    await expect(edit!.run({ file: PDF, folder: 'archive' })).rejects.toThrow(said)
  })
})
