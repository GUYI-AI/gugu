// @vitest-environment node
/** #6492 第 3 刀:agent 碰群文件夹,对着迁移完的真库 —— 客户端这一侧的真代码 + 库那一侧的 chat.workspace_*_as。
 * RPC 名、参数名、返回形状、拒绝原文,两边任一改动都在这里红。
 * 客户端是 App 的 `gugu.files` 替 agent 干活的那条路(app-files-core 带 asAgent,群文件夹工具搬进 App 的 A2 / G5 / G1):
 * 群文件夹 App 的工具(workspace__*)经它读写;咕咕 MCP 自己不再有 workspace 工具。
 * 工作区 App L4(gugu-supabase 20260929064500):*_as 只回元数据(list 在库里分页筛选),按 uuid 查行。
 * 文本文件的内容读改走文件服务,不在这个 job 里(本 job 只起了 db)。
 * rpc 以主人身份(authenticated + JWT sub)按参数名调函数,与 PostgREST 调 RPC 同一个判权上下文;
 * 存成文件的字节(#7290 gugu-3)经 attachments 函数:这里换成它在库里做的那两步 —— 把上传登记成 blob(service_role 的
 * file_blob_register),再以调用者身份调 file_place_as / file_replace_as(sb#143);OSS 不在这个栈上。桶的删除桩只记账。
 * 每条用例 BEGIN…ROLLBACK;loopback 护栏防止它碰共享库/生产库。
 */
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

interface DatabaseClient {
  connect(): Promise<void>
  end(): Promise<void>
  query<Row = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: Row[]; fields: Array<{ name: string }> }>
}
const { Client } = createRequire(import.meta.url)('pg') as {
  Client: new (config: { connectionString: string; types: { getTypeParser: (oid: number) => (value: string) => unknown } }) => DatabaseClient
}
const { getTypeParser } = createRequire(import.meta.url)('pg').types as { getTypeParser: (oid: number) => (value: string) => unknown }
// Timestamps stay the text PostgREST answers with (a stamp is an opaque string handed back as given), not a JS Date.
const TIMESTAMPTZ = 1184
const connectionString = (process.env.GUGU_INTEGRATION_DATABASE_URL ?? '').trim()
let db: DatabaseClient
beforeAll(async () => {
  const target = new URL(connectionString)
  if (!['postgres:', 'postgresql:'].includes(target.protocol)
    || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) {
    throw new Error('workspaceAgentScope6492 requires loopback PostgreSQL')
  }
  db = new Client({ connectionString, types: { getTypeParser: (oid) => (oid === TIMESTAMPTZ ? (value: string) => value : getTypeParser(oid)) } })
  await db.connect()
})
afterAll(async () => { await db?.end() })
beforeEach(async () => { await db.query('BEGIN') })
afterEach(async () => {
  if (!db) return
  try {
    await db.query('RESET role')
    await db.query('SET CONSTRAINTS ALL IMMEDIATE')
  } finally {
    await db.query('ROLLBACK')
  }
})

async function human(name: string): Promise<string> {
  const id = randomUUID()
  await db.query(`INSERT INTO auth.users (id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
    VALUES ($1,'authenticated','authenticated',$2,'{}','{}',now(),now())`, [id, `${id}@6492ws.example.invalid`])
  await db.query(`INSERT INTO identity.users (id,type,display_name) VALUES ($1,'human',$2)
    ON CONFLICT (id) DO UPDATE SET display_name=EXCLUDED.display_name`, [id, name])
  await db.query(`INSERT INTO identity.gugu_devices (device_id,user_id,label,hostname,platform)
    VALUES ($1,$2,'6492','6492','darwin')`, [`dev-${id}`, id])
  return id
}
async function asUser(id: string): Promise<void> {
  await db.query('SET LOCAL role TO authenticated')
  await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: 'authenticated' })])
}

interface World { owner: string; peer: string; agent: string; group: string }
async function world(peerOwnsGroup = false): Promise<World> {
  const owner = await human('Owner')
  const peer = await human('Peer')
  const agent = randomUUID()
  await db.query(`INSERT INTO identity.users (id,type,display_name,owner_user_id,device_id)
    VALUES ($1,'agent','Workspace Agent',$2,$3)`, [agent, owner, `dev-${owner}`])
  const group = randomUUID()
  const groupOwner = peerOwnsGroup ? peer : owner
  await asUser(groupOwner)
  await db.query('SELECT chat.create_gugu_group($1,$2,$3,$4::jsonb)', [group, 'Workspace group', groupOwner, '[]'])
  await db.query('RESET role')
  await db.query("INSERT INTO chat.chat_members(chat_id,user_id,role) VALUES ($1,$2,'member')", [group, peerOwnsGroup ? owner : peer])
  await db.query('RESET role')
  return { owner, peer, agent, group }
}

/** The signed-in person this case runs as: their token is what every *_as door judges (the person owns the agent). */
let current: World | null = null
const removed: string[] = []
const warned: unknown[][] = []

/**
 * The client the App runtime uses, answered by this database: an RPC by parameter name as the person (PostgREST's
 * context); a table read is refused — what acts for an agent goes through its door only; the bucket is a stub.
 */
const client = {
  rpc: (name: string, body: Record<string, unknown>) => {
    const run = async (columns = '*') => {
      if (columns !== '*' && !/^[a-z_]+(?:,[a-z_]+)*$/.test(columns)) throw new Error(`bad rpc projection ${columns}`)
      if (!/^[a-z_]+$/.test(name)) throw new Error(`bad rpc name ${name}`)
      const keys = Object.keys(body)
      for (const key of keys) if (!/^p_[a-z_]+$/.test(key)) throw new Error(`bad rpc argument ${key}`)
      await db.query('SAVEPOINT rpc_call')
      try {
        await asUser(current!.owner)
        const result = await db.query(
          `SELECT ${columns} FROM chat.${name}(${keys.map((key, index) => `${key} => $${index + 1}`).join(', ')})`,
          keys.map((key) => body[key]),
        )
        await db.query('RESET role')
        await db.query('RELEASE SAVEPOINT rpc_call')
        // A SETOF of a plain type (workspace_deletable_as) comes back as its values, as PostgREST answers it.
        const plain = result.fields.length === 1 && result.fields[0]!.name === name
        return { data: plain ? result.rows.map((row) => (row as Record<string, unknown>)[name]) : result.rows, error: null }
      } catch (error) {
        await db.query('ROLLBACK TO SAVEPOINT rpc_call')
        await db.query('RESET role')
        // As PostgREST hands a refusal on: SQLSTATE plus the sentence and a door's hint. Rolling-deployment
        // compatibility distinguishes a missing projected column (42703) from a denied read (42501).
        const { code, hint, detail } = error as { code?: string; hint?: string; detail?: string }
        return { data: null, error: { code: code ?? '', message: String((error as Error).message), hint: hint ?? '', details: detail ?? '' } }
      }
    }
    // PostgREST runs only when awaited; select changes the real SQL projection before that execution.
    return {
      select: (columns: string) => run(columns),
      then: (...args: Parameters<ReturnType<typeof run>['then']>) => run().then(...args),
    }
  },
  from: (table: string) => {
    throw new Error(`acting for an agent reads no table directly: ${table}`)
  },
  storage: {
    from: (bucket: string) => ({
      // Supabase 不许直删 storage.objects(「Use the Storage API instead」),桩只记下删了哪个对象。
      remove: async (paths: string[]) => {
        removed.push(...paths.map((path) => `${bucket}/${path}`))
        return { error: null }
      },
    }),
  },
}
vi.mock('@gugu/core/cloud/supabase', () => ({ createGuguSupabaseClient: () => client }))
vi.mock('@main/core/apps/account-token', () => ({ currentAccountAccessToken: async () => `h.${Buffer.from(JSON.stringify({ sub: current!.owner })).toString('base64url')}.s` }))
vi.mock('@main/core/apps/file-sync', () => ({ fileSync: { ensureFor: () => undefined } }))
vi.mock('@main/lib/logger', () => ({ log: { warn: () => undefined } }))
const { handedChatsAs } = await import('../../../apps/desktop/electron/session/main/core/apps/app-program-surface')

/** Staged uploads (the bytes the attachments function would read back from OSS), by staging key. */
const staged = new Map<string, Uint8Array>()
/**
 * The attachments function's place, as it is in the database: the staged bytes registered as a blob (service_role, as the
 * function does after reading them), then the *_as door as the signed-in person — its refusal mapped as the function maps it.
 */
const { workspaceUploadKind } = await import('@gugu/core/shared/workspaceUpload.mjs')
vi.mock('@gugu/core/cloud/attachmentsApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@gugu/core/cloud/attachmentsApi')>()
  return {
    ...real,
    configuredEndpoint: (token: string) => ({ supabaseUrl: 'http://attachments.invalid', anonKey: 'anon', token }),
    withUploadedAttachment: async (_endpoint: unknown, file: { bytes: Uint8Array }, _scope: unknown, use: (key: string) => Promise<unknown>) => {
      const key = `staging/${current!.owner}/${randomUUID()}`
      staged.set(key, new Uint8Array(file.bytes))
      return use(key)
    },
    placeAttachment: async (_endpoint: unknown, args: Record<string, unknown>) => {
      const key = String(args.staging_key)
      const bytes = staged.get(key)!
      await db.query('SET LOCAL role service_role')
      await db.query('SELECT chat.file_blob_register($1,$2,$3,$4,$5,null,null)',
        [current!.owner, key, createHash('sha256').update(bytes).digest('hex'), bytes.byteLength, args.content_type ?? 'application/octet-stream'])
      await db.query('RESET role')
      // The function's registration: a text file the shared classifier makes a document is placed as one (registerStaged).
      const kind = args.file_name ? workspaceUploadKind(String(args.file_name), String(args.content_type ?? ''), bytes) : null
      if (kind?.kind === 'document') {
        await db.query('UPDATE chat.file_blob_uploads SET document=$2 WHERE staging_key=$1', [key, { text: kind.text, content_type: kind.contentType }])
      }
      const as = args.as_user_id ?? current!.owner
      const { data, error } = args.item_id
        ? await client.rpc('file_replace_as', { p_staging_key: key, p_item_id: args.item_id, p_as_user_id: as, p_expected_updated_at: args.expected_updated_at })
        : await client.rpc('file_place_as', { p_staging_key: key, p_chat_id: args.chat_id, p_as_user_id: as, p_file_name: args.file_name, p_folder: args.folder ?? null, p_source_message_ids: args.source_message_ids ?? [], p_read_only: args.read_only ?? false })
      if (error) {
        // The folder's own refusals pass through with their hint as the code and what they say besides (refusalFromDb).
        const [status, code] = error.hint === 'workspace_version_conflict' ? [409, 'version_conflict']
          : error.hint.startsWith('workspace_') ? [400, error.hint]
          : /not a chat you are a member of|Not allowed to act as|permission denied/i.test(error.message) ? [403, 'denied'] : [400, 'invalid']
        throw new real.AttachmentsError('place', status, code, error.message, error.details || undefined)
      }
      return (data as Array<Record<string, unknown>>)[0]
    },
  }
})

const { createAppFiles } = await import('../../../apps/desktop/src/session/shared/extensions/app-files-core')

function agentFiles(w: World) {
  current = w
  removed.length = 0
  const files = createAppFiles({
    account: async () => ({ token: 'owner-token', userId: w.owner }),
    hasCapability: () => true,
    sync: { ensureFor: () => undefined, pageFor: () => ({}), grant: () => undefined, revoke: () => undefined, ungrant: () => undefined } as never,
    identities: async () => [],
    faces: async () => ({}),
    filesUrl: () => 'http://files.invalid',
    warn: (...args: unknown[]) => { warned.push(args) },
  })
  const surface = { pageId: -1, extensionId: 'workspace', itemId: null, asAgent: w.agent }
  const bytes = (data: string | number[]) => {
    const buffer = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data)
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  }
  return { files, surface, bytes }
}
async function join(w: World): Promise<void> {
  await db.query("INSERT INTO chat.chat_members (chat_id,user_id,role) VALUES ($1,$2,'member')", [w.group, w.agent])
}

async function topicOf(source: string, creator: string): Promise<string> {
  await db.query('RESET role')
  const topic = randomUUID()
  const message = randomUUID()
  await db.query(`INSERT INTO chat.messages (id,chat_id,sender_user_id,content,content_type)
    VALUES ($1,$2,$3,'Topic source','text')`, [message, source, creator])
  await db.query(`INSERT INTO chat.chats (id,kind,name,creator_user_id,source_chat_id,source_message_id)
    VALUES ($1,'topic','Resource topic',$2,$3,$4)`, [topic, creator, source, message])
  await db.query("INSERT INTO chat.chat_members (chat_id,user_id,role) VALUES ($1,$2,'owner')", [topic, creator])
  return topic
}

describe('topic resources use the source container through the real App SDK and database', () => {
  it.each([false, true])('normal agent invitation joins the source; leaving the topic keeps source access (legacy participant=%s)', async (legacyParticipant) => {
    const w = await world()
    const topic = await topicOf(w.group, w.owner)
    if (legacyParticipant) await db.query("INSERT INTO chat.chat_members (chat_id,user_id,role) VALUES ($1,$2,'member')", [topic, w.agent])
    const { files } = agentFiles(w)
    const made = await files.create(w.group, { name: 'shared-with-invited-agent.md', content: 'Source membership' })
    await expect(files.groupFiles(topic, { asAgent: w.agent })).rejects.toMatchObject({ code: 'denied' })
    expect((await client.rpc('add_group_agent', { p_chat_id: topic, p_agent_user_id: w.agent, p_message: 'Join this topic', p_as_user_id: w.owner, p_as_task: false })).error).toBeNull()
    const seats = async () => (await db.query<{ chat_id: string }>('SELECT chat_id FROM chat.chat_members WHERE user_id=$1 AND chat_id=ANY($2::text[]) ORDER BY chat_id', [w.agent, [w.group, topic]])).rows.map((row) => row.chat_id).sort()
    expect(await seats()).toEqual([w.group, topic].sort())
    expect((await files.groupFiles(topic, { asAgent: w.agent })).map((entry) => entry.id)).toContain(made.id)
    expect((await client.rpc('remove_group_member_as', { p_chat_id: topic, p_member_user_id: w.agent, p_as_user_id: w.owner })).error).toBeNull()
    expect(await seats()).toEqual([w.group])
    expect((await files.groupFiles(w.group, { asAgent: w.agent })).map((entry) => entry.id)).toContain(made.id)
  })

  it.each(['group', 'dm'] as const)('%s topics create/list/open the source file, and reject another source', async (kind) => {
    const w = await world()
    if (kind !== 'group') {
      const dm = randomUUID()
      await db.query('INSERT INTO chat.chats (id,kind,creator_user_id) VALUES ($1,$2,$3)', [dm, kind, w.owner])
      await db.query("INSERT INTO chat.chat_members (chat_id,user_id,role) VALUES ($1,$2,'owner'),($1,$3,'member')", [dm, w.owner, w.peer])
      w.group = dm
    }
    await join(w)
    const topic = await topicOf(w.group, w.owner)
    const other = await world()
    const otherTopic = await topicOf(other.group, other.owner)
    // The owner may see both sources, so a mismatched reference exercises container comparison, not invisibility.
    await db.query("INSERT INTO chat.chat_members (chat_id,user_id,role) VALUES ($1,$2,'member')", [other.group, w.owner])
    const { files, surface } = agentFiles(w)
    const made = await files.create(topic, { name: 'topic-notes.md', content: 'One resource container' }, { asAgent: w.agent })
    expect(made.chat).toBe(w.group)
    expect(await files.resourceChat(w.group, { asAgent: w.agent })).toBe(w.group)
    expect(await files.openTarget(surface, { ref: { chat: w.group, id: made.id } })).toMatchObject({ chatId: w.group, itemId: made.id })
    expect((await files.groupFiles(topic, { asAgent: w.agent })).map((entry) => entry.id)).toContain(made.id)
    expect(await files.openTarget(surface, { ref: { chat: topic, id: made.id } })).toMatchObject({ chatId: w.group, itemId: made.id })
    const person = { ...surface, asAgent: null }
    await expect(files.openTarget(person, { ref: { chat: otherTopic, id: made.id } })).rejects.toMatchObject({ code: 'invalid' })
    expect(await files.groupEntries(topic, [made.id], { asAgent: w.agent })).toMatchObject({ entries: [{ id: made.id, chat: w.group }], gone: [] })
    expect((await db.query('SELECT id FROM chat.workspace_items WHERE chat_id=$1', [topic])).rows).toEqual([])
    expect((await db.query('SELECT user_id FROM chat.chat_members WHERE chat_id=$1 AND user_id=$2', [topic, w.agent])).rows).toEqual([])
  })

  it('a legacy agent-only source seat retains file access until the agent leaves', async () => {
    const w = await world(true)
    await join(w)
    const topic = await topicOf(w.group, w.peer)
    await db.query('DELETE FROM chat.chat_members WHERE chat_id=$1 AND user_id=$2', [w.group, w.owner])
    expect((await db.query('SELECT user_id FROM chat.chat_members WHERE chat_id=$1 AND user_id=$2', [w.group, w.agent])).rows).toEqual([])
    // New owner departures carry their Agents; restore the legacy Agent-only group
    // seat to retain actor-scoped access coverage for existing memberships.
    await db.query("INSERT INTO chat.chat_members(chat_id,user_id,role) VALUES ($1,$2,'member')", [w.group, w.agent])
    const { files, surface } = agentFiles(w)
    const made = await files.create(topic, { name: 'agent-source.md', content: 'Actor membership' }, { asAgent: w.agent })
    expect(await files.resourceChat(topic, { asAgent: w.agent })).toBe(w.group)
    const publicId = String((await db.query<{ public_id: number }>('SELECT public_id FROM chat.chats WHERE id=$1', [topic])).rows[0]!.public_id)
    for (const named of [topic, publicId]) {
      expect(await handedChatsAs(w.agent, [named])).toEqual([{ chatId: topic, resourceChatId: w.group, agentUserId: w.agent }])
    }
    expect(await files.openTarget(surface, { ref: { chat: topic, id: made.id } })).toMatchObject({ chatId: w.group })
    await db.query('DELETE FROM chat.chat_members WHERE chat_id=$1 AND user_id=$2', [w.group, w.agent])
    await expect(files.groupFiles(topic, { asAgent: w.agent })).rejects.toMatchObject({ code: 'denied' })
    await expect(files.openTarget(surface, { ref: { chat: topic, id: made.id } })).rejects.toMatchObject({ code: 'not-found' })
    for (const named of [topic, publicId]) await expect(handedChatsAs(w.agent, [named])).rejects.toThrow('not a chat you are in')
  })
})

describe('#6492 an App acting for an agent, against the migrated database', () => {
  it('主人在、agent 不在 ⇒ list / 按 id 找文件都拒;agent 入群后同一批读能读到', async () => {
    const w = await world()
    // A file owner made, written directly as the server (people write only through the doors since gugu-supabase 20261017083403).
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO chat.workspace_items (chat_id, kind, filename, inline_text, created_by) VALUES ($1,'document','Owner notes.md','OWNER-6492',$2) RETURNING id`,
      [w.group, w.owner],
    )
    await db.query('RESET role')
    const doc = rows[0]!.id
    const { files, surface } = agentFiles(w)
    // 库的拒绝原文随私聊放开(gugu-supabase #97)从「a group or topic」改成「a chat」:这里只核不变的那半句。
    await expect(files.groupFiles(w.group, { asAgent: w.agent })).rejects.toMatchObject({ code: 'denied', message: expect.stringMatching(/you are a member of/) })
    await expect(files.openTarget(surface, { ref: { chat: w.group, id: doc } })).rejects.toMatchObject({ code: 'not-found' })

    await join(w)
    expect((await files.groupFiles(w.group, { asAgent: w.agent })).map((entry) => entry.id)).toEqual([doc])
    expect(await files.openTarget(surface, { ref: { chat: w.group, id: doc } })).toMatchObject({ chatId: w.group, itemId: doc })
  })

  it('a folder past 1,000 items reads whole when the database leaves total out (gugu-supabase workspace_list_recent_page): every row, once', async () => {
    const w = await world()
    await join(w)
    const folder = (await db.query<{ id: string }>(
      `INSERT INTO chat.workspace_items (chat_id, kind, filename, content_type, created_by) VALUES ($1,'folder','Many','inode/directory',$2) RETURNING id`,
      [w.group, w.owner])).rows[0]!.id
    await db.query(`INSERT INTO chat.workspace_items (chat_id, parent_id, kind, filename, inline_text, created_by)
      SELECT $1, $2, 'document', 'n' || g || '.md', '', $3 FROM generate_series(1, 1201) g`, [w.group, folder, w.owner])
    await db.query('RESET role')
    const { files } = agentFiles(w)
    const listed = await files.groupFiles(w.group, { asAgent: w.agent, folder })
    expect(listed).toHaveLength(1201)
    expect(new Set(listed.map((entry) => entry.id)).size).toBe(1201)
  })

  it('an App opened in a chat keeps its chatFile in .appdata/<App id>: an older chat\'s first-made file of that name is moved in and said; a new chat gets {} there', async () => {
    const w = await world()
    const { files } = agentFiles(w)
    const manifest = { id: 'board', contributes: { tabs: [{ name: 'main', title: 'Board', chatFile: 'x.board.json', opensFiles: { chat: ['.board.json'] } }] } } as never
    const opened = (chatId: string, as = files) => (as.appInChat.call({ groupFile: async (_chat: string | undefined, itemId: string) => ({ itemId }) } as never, chatId, manifest) as Promise<{ open: { itemId: string } }>)
      .then((answer) => answer.open.itemId)
    const pathOf = async (id: string) => (await db.query<{ path: string }>('SELECT chat.workspace_path_of($1) AS path', [id])).rows[0]?.path
    // An older chat: the data in a subfolder, and a later empty one an older build made at the top.
    const data = await files.create(w.group, { name: 'x.board.json', content: '{"cards":3}', folder: 'Other files' })
    const later = await files.create(w.group, { name: 'x.board.json', content: '{}' })
    await db.query('RESET role')
    await db.query("UPDATE chat.workspace_items SET created_at = now() + interval '1 minute' WHERE id = $1", [later.id])
    warned.length = 0
    expect(await opened(w.group)).toBe(data.id)
    expect(await pathOf(data.id)).toBe('.appdata/board/x.board.json')
    expect(warned).toEqual([[expect.any(String), expect.objectContaining({ moved: data.id, from: 'Other files/x.board.json', others: [later.id] })]])
    // Opened again: that file where it now is, nothing moved.
    warned.length = 0
    expect(await opened(w.group)).toBe(data.id)
    expect(warned).toEqual([])
    expect(await pathOf(later.id)).toBe('x.board.json')

    const empty = await world()
    const made = await opened(empty.group, agentFiles(empty).files)
    expect(await pathOf(made)).toBe('.appdata/board/x.board.json')
    expect((await db.query('SELECT inline_text FROM chat.workspace_items WHERE id = $1', [made])).rows).toEqual([{ inline_text: '{}' }])
  })

  it('*_as 按 uuid 查行:不是 uuid 的串与不存在同一句话;get_as 仍带正文给已发出的 MCP,其余只回元数据', async () => {
    const w = await world()
    await join(w)
    const { files, surface } = agentFiles(w)
    for (const bad of [randomUUID(), `${randomUUID()}' OR 1=1 --`]) {
      await expect(files.rename(surface, { ref: { id: bad }, name: 'x' })).rejects.toMatchObject({ code: 'not-found' })
    }
    const created = await files.create(w.group, { name: 'Plan.md', content: 'BODY-6492' }, { asAgent: w.agent })
    // 大写的 uuid 也是同一行(按 uuid 比,不按文本比)。
    expect(((await client.rpc('workspace_get_as', { p_item_id: created.id.toUpperCase(), p_as_user_id: w.agent })).data ?? [])[0]).toMatchObject({ id: created.id })
    const columnsOf = async (sql: string, values: unknown[]) => {
      await asUser(w.owner)
      const { fields } = await db.query(sql, values)
      await db.query('RESET role')
      return fields.map((field) => field.name).sort()
    }
    const meta = ['chat_id', 'content_type', 'created_at', 'created_by', 'filename', 'id', 'kind', 'pointer', 'size_bytes', 'source_message_ids', 'updated_at']
    // get_as also hands back the file's epoch: the agent opens <id>@<epoch> on the file service (gugu-supabase 20260929192000, F16).
    // 子文件夹(gugu-supabase 20261016012659)起 get / list 每行还带 parent_id / system_role / path:这两条只钉「至少有这些」,新旧库都过。
    expect(await columnsOf('SELECT * FROM chat.workspace_get_as($1, $2)', [created.id, w.agent])).toEqual(expect.arrayContaining([...meta, 'inline_text', 'epoch']))
    expect(await columnsOf('SELECT * FROM chat.workspace_list_as($1, $2)', [w.group, w.agent])).toEqual(expect.arrayContaining([...meta, 'total']))
    // 改名 = 原地 move(gugu-supabase 20261017083403 起 workspace_update_document_as 没了)。
    expect(await columnsOf('SELECT * FROM chat.workspace_move_as($1, $2, NULL, $3)', [created.id, w.agent, 'Plan 2.md'])).toEqual(expect.arrayContaining(meta))
    // 已发出的旧 MCP 只按名传前两个参数:list 照旧拿到全部行(只剩元数据),get 照旧带正文。
    await asUser(w.owner)
    const oldList = await db.query('SELECT * FROM chat.workspace_list_as(p_chat_id => $1, p_as_user_id => $2)', [w.group, w.agent])
    const oldGet = await db.query<{ inline_text: string }>('SELECT inline_text FROM chat.workspace_get_as(p_item_id => $1, p_as_user_id => $2)', [created.id, w.agent])
    await db.query('RESET role')
    expect(oldList.rows).toHaveLength(1)
    expect(oldGet.rows[0]?.inline_text).toBe('BODY-6492')
    const projected = await client.rpc('workspace_get_as', { p_item_id: created.id, p_as_user_id: w.agent }).select('id,filename')
    expect(projected.error).toBeNull()
    expect(projected.data).toEqual([{ id: created.id, filename: 'Plan 2.md' }])
  })

  it('workspace_list_as 在库里分页与筛选(已发出的 MCP 用它):总数、下一段、名字按字面(% _ 不是通配)、种类;按名字找文件也用它', async () => {
    const w = await world()
    await join(w)
    const { files, surface } = agentFiles(w)
    const names = ['100% done.md', 'a_b.md', 'axb.md', 'Notes.md']
    for (const name of names) await files.create(w.group, { name, content: '' }, { asAgent: w.agent })
    const list = async (args: Record<string, unknown>) =>
      ((await client.rpc('workspace_list_as', { p_chat_id: w.group, p_as_user_id: w.agent, ...args })).data ?? []) as Array<{ filename: string; total: string }>
    const first = await list({ p_offset: 0, p_limit: 3 })
    expect(first).toHaveLength(3)
    expect(Number(first[0]!.total)).toBe(4)
    expect(await list({ p_offset: 3, p_limit: 3 })).toHaveLength(1)
    expect(await list({ p_offset: 40, p_limit: 20 })).toEqual([])
    expect((await list({ p_name: '%' })).map((row) => row.filename)).toEqual(['100% done.md'])
    expect((await list({ p_name: '_' })).map((row) => row.filename)).toEqual(['a_b.md'])
    expect((await list({ p_name: 'NOTES' })).map((row) => row.filename)).toEqual(['Notes.md'])
    expect(await list({ p_kind: 'file' })).toEqual([])
    // The App names a file by its name through the same door: exactly that name, never the ILIKE neighbour.
    expect(await files.rename(surface, { ref: { chat: w.group, name: 'a_b.md' }, name: 'a_b.txt' })).toMatchObject({ name: 'a_b.txt' })
    expect((await files.groupFiles(w.group, { asAgent: w.agent })).map((entry) => entry.name).sort()).toEqual(['100% done.md', 'Notes.md', 'a_b.txt', 'axb.md'])
  })

  it('建文件、改名(不动内容)、上传、给文件改名、删除:created_by 是 agent,来源消息记上;存成文件的是一份 blob,客户端不删字节', async () => {
    const w = await world()
    await join(w)
    const { files, surface, bytes } = agentFiles(w)
    const message = randomUUID()

    // A document's name is its format: one without a text suffix is refused, never guessed (gugu-supabase workspace_document_type).
    await expect(files.create(w.group, { name: 'Plan', content: 'v1' }, { asAgent: w.agent })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('「Plan」没有文本文件的后缀') })
    const created = await files.create(w.group, { name: 'Plan.md', content: 'v1', sourceMessageIds: [message] }, { asAgent: w.agent })
    expect(created).toMatchObject({ name: 'Plan.md', contentType: 'text/markdown', type: 'text', createdBy: { id: `user:${w.agent}` }, sourceMessageIds: [message] })
    await expect(files.rename(surface, { ref: { id: created.id }, name: 'Plan' })).rejects.toMatchObject({ code: 'invalid' })
    expect(await files.rename(surface, { ref: { id: created.id }, name: 'Plan.txt' })).toMatchObject({ id: created.id, name: 'Plan.txt', contentType: 'text/plain' })
    const body = await db.query('SELECT inline_text FROM chat.workspace_items WHERE id = $1', [created.id])
    expect(body.rows[0]?.inline_text).toBe('v1')
    const json = await files.create(w.group, { name: 'state.json', content: '{}' }, { asAgent: w.agent })
    // bigint 经 node-pg 回来是字符串,PostgREST 回的是数。
    expect(json).toMatchObject({ contentType: 'application/json' })
    expect(Number(json.size)).toBe(2)

    // 摩擦单 F19:文本类文件上传进来就是活文件(和新建同一种东西),不进桶。
    const [text] = await files.upload(w.group, [{ name: 'report.txt', contentType: '', bytes: bytes('abc') }], { asAgent: w.agent })
    expect(text).toMatchObject({ name: 'report.txt', contentType: 'text/plain', type: 'text', createdBy: { id: `user:${w.agent}` } })
    // 对照:二进制文件存成 file —— 字节是一份 blob(attachments/place),没有 pointer。下面的改名、删除都用它。
    const [stored] = await files.upload(w.group, [{ name: 'report.bin', contentType: '', bytes: bytes([0, 1, 2, 255]) }], { asAgent: w.agent, sourceMessageIds: [message] })
    expect(stored).toMatchObject({ name: 'report.bin', type: 'binary', createdBy: { id: `user:${w.agent}` }, sourceMessageIds: [message] })
    // pointer 按门回的读(gugu-supabase #150 起表上没有这一列,门照旧回、由 blob 推):新旧库都过。
    const held = (await db.query<{ blob_id: string | null }>('SELECT blob_id FROM chat.workspace_items WHERE id = $1', [stored!.id])).rows[0]!
    expect(held).toMatchObject({ blob_id: expect.any(String) })
    await asUser(w.owner)
    expect((await db.query<{ pointer: string | null }>('SELECT pointer FROM chat.workspace_get_as($1, $2)', [stored!.id, w.agent])).rows).toEqual([{ pointer: null }])
    await db.query('RESET role')

    // 改名和 mv 一样,二进制文件也能改;字节不动(还是那一份 blob)。
    expect(await files.rename(surface, { ref: { id: stored!.id }, name: 'final report.bin' })).toMatchObject({ name: 'final report.bin' })
    expect((await db.query('SELECT blob_id FROM chat.workspace_items WHERE id = $1', [stored!.id])).rows[0]?.blob_id).toBe(held.blob_id)

    // 删掉:字节没人用了由服务端回收,客户端一个对象都不删。
    await files.remove(surface, { ref: { id: stored!.id } })
    expect(removed).toEqual([])
    const left = await db.query('SELECT id FROM chat.workspace_items WHERE chat_id = $1 ORDER BY created_at, id', [w.group])
    expect(left.rows.map((row) => row.id).sort()).toEqual([created.id, json.id, text!.id].sort())
  })

  it('删别人建的 ⇒ denied,什么都不删:库在子文件夹迁移(gugu-supabase 20261016012659)起说人话、码在 HINT,之前说英文,两种都认', async () => {
    const w = await world()
    await join(w)
    // A file peer made, written directly as the server (people write only through the doors since gugu-supabase 20261017083403).
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO chat.workspace_items (chat_id, kind, filename, inline_text, created_by) VALUES ($1,'document','Peer notes.md','PEER-6492',$2) RETURNING id`,
      [w.group, w.peer],
    )
    await db.query('RESET role')
    const { files, surface } = agentFiles(w)
    await expect(files.remove(surface, { ref: { id: rows[0]!.id } })).rejects.toMatchObject({ code: 'denied' })
    expect((await db.query('SELECT id FROM chat.workspace_items WHERE id = $1', [rows[0]!.id])).rows).toHaveLength(1)
  })

  it('不在的群里上传 ⇒ 库里先拒,一个字节都不传', async () => {
    const w = await world()
    const { files, bytes } = agentFiles(w)
    staged.clear()
    await expect(files.upload(w.group, [{ name: 'leak.bin', contentType: '', bytes: bytes([1, 2]) }], { asAgent: w.agent }))
      .rejects.toMatchObject({ code: 'denied', message: expect.stringMatching(/you are a member of/) })
    expect(staged.size).toBe(0)
  })
})

/** G1(gugu-supabase 20261011011000):agent 的新内容经 files.replace 换进同一个文件 —— 和人在 App 里换内容同一个 RPC。一个文件就是一个对象:没有历史版本。 */
describe('G1 files.replace acting for an agent: new content for a stored file', () => {
  it('same item, new bytes in place, no versions kept; a stale or missing stamp is refused; a text file is not replaced; removing it deletes no bytes here', async () => {
    const w = await world()
    await join(w)
    const { files, surface, bytes } = agentFiles(w)
    const [uploaded] = await files.upload(w.group, [{ name: 'deck.pptx', contentType: '', bytes: bytes([1, 2, 3]) }], { asAgent: w.agent })
    const blobOf = async () => (await db.query<{ blob_id: string }>('SELECT blob_id FROM chat.workspace_items WHERE id = $1', [uploaded!.id])).rows[0]!.blob_id
    const first = await blobOf()
    const replaced = await files.replace(surface, { ref: { id: uploaded!.id }, file: { name: '', contentType: '', bytes: bytes([4, 5, 6, 7]) }, expectedUpdatedAt: uploaded!.updatedAt })
    expect(replaced).toMatchObject({ id: uploaded!.id, name: 'deck.pptx', readOnly: false })
    expect(replaced).not.toHaveProperty('version')
    expect(Number(replaced.size)).toBe(4)
    const second = await blobOf()
    expect(second).not.toBe(first)
    // 10-13 换内容要说清从哪里改起(updatedAt):没说 ⇒ 拒,一个字节都不传;说的是旧的 ⇒ 库里拒,内容还是刚换的那份。
    const before = staged.size
    await expect(files.replace(surface, { ref: { id: uploaded!.id }, file: { name: '', contentType: '', bytes: bytes([8]) } }))
      .rejects.toMatchObject({ code: 'invalid', message: expect.stringMatching(/needs what you started from/) })
    expect(staged.size).toBe(before)
    await expect(files.replace(surface, { ref: { id: uploaded!.id }, file: { name: '', contentType: '', bytes: bytes([8]) }, expectedUpdatedAt: '2000-01-01T00:00:00Z' }))
      .rejects.toMatchObject({ code: 'content-changed', message: expect.stringMatching(/changed after it was read/) })
    expect(await blobOf()).toBe(second)
    // A text document's new content goes to the server's door too (API 67), never refused here: the database takes it only
    // once the file service has checked it against the live text (prepared), which this fixture has no service for.
    const doc = await files.create(w.group, { name: 'Notes.md', content: 'x' }, { asAgent: w.agent })
    await expect(files.replace(surface, { ref: { id: doc.id }, file: { name: '', contentType: '', bytes: bytes('# y') }, expectedUpdatedAt: doc.updatedAt }))
      .rejects.toThrow(/Document replacement is not prepared/)

    removed.length = 0
    await files.remove(surface, { ref: { id: uploaded!.id } })
    expect(removed).toEqual([])
  })
})

/**
 * Folder rules (gugu-supabase 20261205010000_folder_rules): the App SDK's `files.rules` / `files.setRules` against the
 * database's `workspace_rules_*_as`, and a write a rule refuses as an App reads it, whichever door refused.
 */
describe('folder rules through the real App SDK and database', () => {
  const RULES = `match "/contracts/**" {
  deny create, rename if kind != "folder" && !name.matches(r"^[0-9]{8}-.+\\.md$") : "Name contracts 20261204-title.md"
  deny delete unless actor.kind == "human"
}`
  const NAMING = 'deny create, rename if kind != "folder" && !name.matches(r"^[0-9]{8}-.+\\.md$") : "Name contracts 20261204-title.md"'

  it('the group owner saves rules at the revision read; a member agent reads them and may not change them', async () => {
    const w = await world()
    await join(w)
    const { files } = agentFiles(w)
    expect(await files.rules(w.group)).toEqual({ chat: w.group, rules: '', revision: 0, updatedAt: null, canEdit: true })
    const saved = await files.setRules(w.group, { rules: RULES, revision: 0 })
    expect(saved).toMatchObject({ chat: w.group, rules: RULES, revision: 1, canEdit: true, updatedAt: expect.any(String) })
    expect(await files.rules(w.group, { asAgent: w.agent })).toEqual({ ...saved, canEdit: false })
    await expect(files.setRules(w.group, { rules: '' }, { asAgent: w.agent })).rejects.toMatchObject({ code: 'denied' })
    // Someone else saved since revision 0 was read: nothing is written.
    await expect(files.setRules(w.group, { rules: '', revision: 0 })).rejects.toMatchObject({ code: 'content-changed' })
    await expect(files.setRules(w.group, { rules: 'match "/a" {\n  allow create\n}', revision: 1 })).rejects.toMatchObject({
      code: 'invalid', detail: { reason: 'rules-syntax', line: 2, column: 3, message: expect.stringContaining('expected a statement: deny') },
    })
    await expect(files.setRules(w.group, { rules: 7 })).rejects.toMatchObject({ code: 'invalid' })
    expect((await files.rules(w.group)).revision).toBe(1)
    // A topic's folder is its source chat's, and so are its rules.
    expect(await files.rules(await topicOf(w.group, w.owner))).toMatchObject({ chat: w.group, revision: 1 })
  })

  it('an agent in its private chat with its owner changes that chat\'s rules', async () => {
    const w = await world()
    const dm = randomUUID()
    await db.query("INSERT INTO chat.chats (id,kind,creator_user_id) VALUES ($1,'dm',$2)", [dm, w.owner])
    await db.query("INSERT INTO chat.chat_members (chat_id,user_id,role) VALUES ($1,$2,'member'),($1,$3,'member')", [dm, w.owner, w.agent])
    const { files } = agentFiles(w)
    expect(await files.setRules(dm, { rules: 'match "/notes/**" { deny delete }', revision: 0 }, { asAgent: w.agent })).toMatchObject({ chat: dm, revision: 1, canEdit: true })
    const note = await files.create(dm, { name: 'n.md', content: 'kept', folder: 'notes' }, { asAgent: w.agent })
    await expect(files.remove({ pageId: -1, extensionId: 'workspace', itemId: null, asAgent: null }, { ref: { id: note.id } }))
      .rejects.toMatchObject({ code: 'denied', detail: { reason: 'folder-rule', op: 'delete', path: '/notes/n.md', rule: 'deny delete' } })
  })

  it('a write a rule refuses says which statement, through every door: create, upload, move, rename, delete', async () => {
    const w = await world()
    await join(w)
    const { files, surface, bytes } = agentFiles(w)
    await files.setRules(w.group, { rules: RULES })
    const refusal = (op: string, path: string, line: number, rule: string, more: Record<string, unknown> = {}) =>
      ({ code: 'denied', detail: { reason: 'folder-rule', op, path, match: '/contracts/**', line, rule, ...more } })

    await expect(files.create(w.group, { name: 'draft.md', content: 'x', folder: 'contracts' }, { asAgent: w.agent })).rejects.toMatchObject({
      ...refusal('create', '/contracts/draft.md', 2, NAMING, { message: 'Name contracts 20261204-title.md' }),
      message: expect.stringContaining('A folder rule of this chat does not allow putting /contracts/draft.md there: Name contracts 20261204-title.md.'),
    })
    // An upload goes through attachments/place: the same refusal, with the file it stopped at.
    await expect(files.upload(w.group, [{ name: 'scan.bin', contentType: '', bytes: bytes([1, 2, 3]) }], { asAgent: w.agent, folder: 'contracts' })).rejects.toMatchObject({
      ...refusal('create', '/contracts/scan.bin', 2, NAMING), message: expect.stringMatching(/^Upload stopped at scan\.bin \(.*A folder rule of this chat/),
    })
    const kept = await files.create(w.group, { name: '20261204-lease.md', content: 'x', folder: 'contracts' }, { asAgent: w.agent })
    const loose = await files.create(w.group, { name: 'notes.md', content: 'x' }, { asAgent: w.agent })
    await expect(files.move(surface, { ref: { id: loose.id }, folder: 'contracts' })).rejects.toMatchObject(refusal('create', '/contracts/notes.md', 2, NAMING))
    await expect(files.rename(surface, { ref: { id: kept.id }, name: 'lease.md' })).rejects.toMatchObject(refusal('rename', '/contracts/lease.md', 2, NAMING))
    // Leaving the folder is delete there, and an agent may not delete: the person may.
    const leaving = refusal('delete', '/contracts/20261204-lease.md', 3, 'deny delete unless actor.kind == "human"')
    await expect(files.move(surface, { ref: { id: kept.id }, folder: '' })).rejects.toMatchObject(leaving)
    await expect(files.remove(surface, { ref: { id: kept.id } })).rejects.toMatchObject(leaving)
    await files.remove({ ...surface, asAgent: null }, { ref: { id: kept.id } })
    const left = await db.query<{ path: string }>('SELECT chat.workspace_path_of(id) AS path FROM chat.workspace_items WHERE chat_id = $1 ORDER BY 1', [w.group])
    expect(left.rows.map((row) => row.path)).toEqual(['contracts', 'notes.md'])
  })

  // The Files App says in Chinese why rules do not parse, by the database's own sentence (rules-messages.js): every
  // sentence the database's parser can say is read from its functions here, so one it gains or rewords turns this red.
  it('every sentence the database says about rules that do not parse is one the Files App has in Chinese', async () => {
    const { RULES_MESSAGES_ZH, rulesMessageZh } = await import('../../../apps/desktop/preinstalled-apps/workspace/rules-messages.js')
    const sources = await db.query<{ prosrc: string }>(
      "SELECT prosrc FROM pg_proc WHERE pronamespace = 'chat'::regnamespace AND proname LIKE 'folder\\_rules\\_%' AND proname <> 'folder_rules_fail'")
    const sentences = new Set<string>()
    for (const { prosrc } of sources.rows) {
      for (const call of prosrc.matchAll(/folder_rules_fail\(([\s\S]*?)\);\n/g)) {
        // Its literals with a space in them are sentences; the others are what a CASE compares with.
        for (const literal of call[1]!.matchAll(/'((?:[^']|'')*)'/g)) if (literal[1]!.includes(' ')) sentences.add(literal[1]!.replaceAll("''", "'"))
      }
    }
    expect(sentences.size).toBeGreaterThan(40)
    expect([...sentences].filter((sentence) => !(sentence in RULES_MESSAGES_ZH))).toEqual([])
    expect(Object.keys(RULES_MESSAGES_ZH).filter((sentence) => !sentences.has(sentence))).toEqual([])
    // And as the database fills one in, through the real refusal.
    const w = await world()
    await join(w)
    const { files } = agentFiles(w)
    const refused = await files.setRules(w.group, { rules: 'match "/a" { deny create if size == "big" }' }).then(() => null, (error: { detail?: { message?: string } }) => error)
    expect(rulesMessageZh(refused?.detail?.message ?? '')).toBe('== 两边得是同一类的值，这里是数字和文字。')
  })
})
