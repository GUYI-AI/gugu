import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProjectFilePublisher } from '../../../../apps/desktop/electron/projectFilePublication'
import { readProjectFile } from '../../../../apps/desktop/electron/heldFileRecords'
const logged = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: logged.warn, error: vi.fn(), debug: vi.fn() }) }))
const copyFault = vi.hoisted(() => ({ mode: '' }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, copyFile: async (...args: Parameters<typeof fs.copyFile>) => {
    await fs.copyFile(...args)
    if (copyFault.mode === 'changed-source') await fs.writeFile(args[0], new Uint8Array([9, 9, 9]))
    if (copyFault.mode === 'copy-failure') throw new Error('injected copy failure')
  } }
})

let home: string, root: string, store: string, env: NodeJS.ProcessEnv
const data = new Uint8Array([0, 255, 3]), file = { name: 'file.bin', bytes: data.buffer, contentType: 'application/octet-stream' }
const row = { id: 'item', chat_id: 'group', filename: 'file.bin', content_type: file.contentType, size_bytes: 3, path: 'file.bin', parent_id: null,
  created_at: '2026-10-24T00:00:00Z', updated_at: '2026-10-24T00:00:00Z', created_by: 'owner', source_message_ids: [], kind: 'file', pointer: null, epoch: 0, read_only: false, system_role: null }
beforeEach(async () => {
  copyFault.mode = ''
  home = await mkdtemp(join(tmpdir(), 'gugu-file-publication-153-')); root = join(home, 'project'); store = join(home, 'project-files'); env = { GUGU_HOME: home }
  await mkdir(root); await mkdir(store); await writeFile(join(root, file.name), data)
})

describe('external selections become durable copies in the device store through the same publisher', () => {
  const selected = () => ({ name: file.name, path: join(home, 'selected.bin'), size: data.length, contentType: file.contentType })
  it('copies into a fenced directory named by its sha256, never overwrites a same-name original, and survives original deletion', async () => {
    const f = fixture(); await writeFile(selected().path, data)
    await f.publish('group', selected(), null, 'owner')
    const [path] = publishedPaths(f)
    expect(path).toBe(`.gugu/attachments/${createHash('sha256').update(data).digest('hex').slice(0, 32)}/file.bin`)
    expect(await readFile(join(store, path))).toEqual(Buffer.from(data))
    await rm(selected().path)
    expect(await readFile(join(store, path))).toEqual(Buffer.from(data))
    expect(await readFile(join(root, file.name))).toEqual(Buffer.from(data))
    expect(await readdir(root)).toEqual([file.name])
  })
  it('reuses a verified indexed copy for repeated identical content even when the incoming name changes', async () => {
    const f = fixture(); await writeFile(selected().path, data)
    await f.publish('group', selected(), null, 'owner')
    await f.publish('group', { ...selected(), name: 'renamed.bin' }, null, 'owner')
    expect(publishedPaths(f)[1]).toBe(publishedPaths(f)[0])
    expect(await readdir(join(store, '.gugu/attachments'))).toHaveLength(1)
    expect(f.rpc.mock.calls.filter(([name]) => name === 'file_device_publish')[1][1].p_filename).toBe('renamed.bin')
  })
  it('imports a pasted file that has no disk path from its bytes, leaving no temp copy behind', async () => {
    const f = fixture(), pasted = { name: 'image.png', path: '', size: data.length, contentType: 'image/png', data: data.buffer }
    await expect(f.publish('group', pasted, null, 'owner')).resolves.toEqual(row)
    const [path] = publishedPaths(f)
    expect(path).toMatch(/^\.gugu\/attachments\/[0-9a-f]{32}\/image\.png$/)
    expect(await readFile(join(store, path))).toEqual(Buffer.from(data))
    expect(f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')?.[1]).toMatchObject({ p_filename: 'image.png', p_type: 'image/png', p_sha: createHash('sha256').update(data).digest('hex') })
    expect((await readdir(tmpdir())).filter(name => name.startsWith('gugu-pasted-'))).toHaveLength(0)
  })
  it('preserves the acting agent when file_put publishes local bytes without a message', async () => {
    const f = fixture()
    await f.publish('group', file, null, 'agent')
    const publication = f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')?.[1]
    expect(publication).toMatchObject({ p_actor: 'agent', p_device: 'device' })
    expect(publication).not.toHaveProperty('p_message')
  })
  // One default for every new file, with a message or without: no folder said (left out, or null) is the attachments
  // folder; the top only when "" says so; any other path, made all the way down.
  it('puts a new file with no folder said in the attachments folder, at the top only for "", else in the folder named', async () => {
    const f = fixture()
    const parents = async (folder: string | null | undefined) => {
      f.rpc.mockClear()
      await f.publish('group', file, folder, 'agent')
      return { mkdir: f.rpc.mock.calls.find(([name]) => name === 'workspace_mkdir_as')?.[1]?.p_path, parent: f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')?.[1]?.p_parent }
    }
    expect(await parents(undefined)).toEqual({ mkdir: '附件', parent: 'attachments-folder' })
    expect(await parents(null)).toEqual({ mkdir: '附件', parent: 'attachments-folder' })
    expect(await parents('')).toEqual({ mkdir: undefined, parent: null })
    expect(await parents('合同/2026')).toEqual({ mkdir: '合同/2026', parent: 'attachments-folder' })
  })
  it('still imports a pasted file when the store contains the temp directory', async () => {
    const f = fixture(), previous = process.env.TMPDIR, inside = join(store, 'tmp')
    await mkdir(inside); process.env.TMPDIR = inside
    try { await f.publish('group', { name: 'image.png', path: '', size: data.length, contentType: 'image/png', data: data.buffer }, null, 'owner') }
    finally { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous }
    const [path] = publishedPaths(f)
    expect(path).toMatch(/^\.gugu\/attachments\/[0-9a-f]{32}\/image\.png$/)
    expect(await readFile(join(store, path))).toEqual(Buffer.from(data))
    expect(await readdir(inside)).toEqual([])
  })
  it('refuses pasted bytes that disagree with the declared size or arrive with a path', async () => {
    const f = fixture(), pasted = { name: 'image.png', path: '', size: data.length, contentType: 'image/png', data: data.buffer }
    await expect(f.publish('group', { ...pasted, size: data.length + 1 }, null, 'owner')).rejects.toThrow('Pasted file')
    await expect(f.publish('group', { ...pasted, path: join(home, 'selected.bin') }, null, 'owner')).rejects.toThrow('Pasted file')
    expect(publishedPaths(f)).toEqual([])
  })
  it.each(['missing', 'corrupt'])('imports again when its kept copy is %s, without reusing invalid bytes', async state => {
    const f = fixture(); await writeFile(selected().path, data)
    await f.publish('group', selected(), null, 'owner')
    const old = join(store, publishedPaths(f)[0])
    if (state === 'missing') await rm(old); else await writeFile(old, new Uint8Array([9, 9, 9]))
    await f.publish('group', selected(), null, 'owner')
    expect(publishedPaths(f)[1]).toBe(publishedPaths(f)[0])
    expect(await readFile(join(store, publishedPaths(f)[1]))).toEqual(Buffer.from(data))
  })
  it.each(['missing', 'corrupt'])('reuses the repaired copy on the next real new-item publication after a %s copy', async state => {
    const f = fixture(), originalRpc = f.rpc.getMockImplementation()!
    f.rpc.mockImplementation(async (name, args) => name === 'file_device_publish' ? { item_id: args.p_item }
      : name === 'workspace_get_as' ? [{ ...row, id: args.p_item_id }] : originalRpc(name, args))
    await writeFile(selected().path, data)
    await f.publish('group', selected(), null, 'owner')
    const old = join(store, publishedPaths(f)[0])
    if (state === 'missing') await rm(old); else await writeFile(old, new Uint8Array([9, 9, 9]))
    await f.publish('group', selected(), null, 'owner')
    await f.publish('group', selected(), null, 'owner')
    expect(new Set(publishedPaths(f)).size).toBe(1)
    expect(await readFile(join(store, publishedPaths(f)[2]))).toEqual(Buffer.from(data))
    expect(await readdir(join(store, '.gugu/attachments'))).toHaveLength(1)
  })
  it.each(['.gugu', '.gugu/attachments'])('rejects a %s symlink escaping the store before copying or publishing', async link => {
    const f = fixture(), outside = join(home, 'outside'); await mkdir(outside); await writeFile(selected().path, data)
    if (link.includes('/')) await mkdir(join(store, '.gugu'))
    await symlink(outside, join(store, link))
    await expect(f.publish('group', selected(), null, 'owner')).rejects.toThrow('outside')
    expect(await readdir(outside)).toEqual([]); expect(publishedPaths(f)).toEqual([])
  })
  it.each(['copy-failure', 'changed-source'])('cleans only its unpublished copy after %s, keeping the user original and no index', async mode => {
    const f = fixture(); await writeFile(selected().path, data); copyFault.mode = mode
    // This fault is injected at Node's copyFile, so exercise that branch on every test platform.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
    try { await expect(f.publish('group', selected(), null, 'owner')).rejects.toThrow() }
    finally { Object.defineProperty(process, 'platform', platform) }
    expect(await readdir(join(store, '.gugu/attachments'))).toEqual([])
    expect(await readFile(join(root, file.name))).toEqual(Buffer.from(data))
    expect(publishedPaths(f)).toEqual([]); expect(await readProjectFile({ item_id: 'item' }, 'owner', 'device', env)).toBeNull()
  })
  it('retains its complete local copy when publication fails, without inventing an indexed reference, and the retry reuses it', async () => {
    const f = fixture(); await writeFile(selected().path, data)
    f.rpc.mockRejectedValueOnce(new Error('publication outcome unknown'))
    await expect(f.publish('group', selected(), null, 'owner')).rejects.toThrow('publication outcome unknown')
    const directories = await readdir(join(store, '.gugu/attachments'))
    expect(directories).toHaveLength(1)
    expect(await readFile(join(store, '.gugu/attachments', directories[0], file.name))).toEqual(Buffer.from(data))
    expect(await readProjectFile({ item_id: 'item' }, 'owner', 'device', env)).toBeNull()
    // The retry publishes that copy rather than leaving one more per attempt.
    await f.publish('group', selected(), null, 'owner')
    expect(await readdir(join(store, '.gugu/attachments'))).toEqual(directories)
  })
})
const publishedPaths = (f: ReturnType<typeof fixture>) => f.rpc.mock.calls.filter(([name]) => name === 'file_device_publish').map(([, args]) => args.p_path as string)
afterEach(async () => { expect(home.startsWith(join(tmpdir(), 'gugu-file-publication-153-'))).toBe(true); await rm(home, { recursive: true, force: true }) })
function fixture(upload = false, identity = { accountId: 'owner', deviceId: 'device' }) {
  let accountId = identity.accountId
  const rpc = vi.fn(async (name: string, _args: Record<string, unknown>): Promise<unknown> => {
    if (name === 'file_device_publish') return { item_id: 'item', ...(_args.p_message ? { message: { id: 'message', file_item_id: 'item' } } : {}) }
    if (name === 'workspace_get_as') return [row]
    if (name === 'workspace_mkdir_as') return [{ id: 'attachments-folder' }]
    // As the server: a send's entries are each the publication of one file, its message the send's row.
    if (name === 'attachment_send') {
      const rows = []
      for (const { op, ...args } of _args.p_files as Record<string, unknown>[]) {
        if (op !== 'publish') throw new Error(`Unexpected entry ${String(op)}`)
        rows.push((await rpc('file_device_publish', args) as { message: unknown }).message)
      }
      return rows
    }
    throw new Error(`Unexpected RPC ${name}`)
  })
  const preview = vi.fn(async (_original: Blob, _contentType: string, _sha256: string) => {})
  const uploads = vi.fn(async () => upload)
  const publish = createProjectFilePublisher({ identity: async () => ({ accountId, deviceId: identity.deviceId }),
    store: async () => store, accountEnv: () => env, rpc, preview, uploads })
  return { publish, rpc, uploads, preview, account: (value: string) => { accountId = value } }
}
describe('a device that keeps what it sends publishes it from its device store', () => {
  it('publishes only metadata and stores authentic workspace fields in the existing local index', async () => {
    const f = fixture()
    expect(await f.publish('group', file, null, 'owner')).toEqual(row)
    const publication = f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')![1]
    expect(publication).toMatchObject({ p_sha: createHash('sha256').update(data).digest('hex'), p_size: 3, p_device: 'device' })
    expect(publication.p_path).toMatch(/^\.gugu\/attachments\/[0-9a-f]{32}\/file\.bin$/)
    expect(publication).not.toHaveProperty('p_expected')
    expect(publication).not.toHaveProperty('p_actor')
    expect(Object.values(publication)).not.toContain(root)
    expect(await readProjectFile({ item_id: 'item' }, 'owner', 'device', env)).toMatchObject({ workspace: { path: row.path, created_at: row.created_at, created_by: row.created_by }, sha256: publication.p_sha })
  })
  it('publishes nothing when the device uploads what it sends: the caller\'s ordinary uploader sends it', async () => {
    const f = fixture(true)
    expect(await f.publish('group', file, null, 'owner')).toBeNull()
    expect(await f.publish('group', { name: 'image.png', path: '', size: data.length, contentType: 'image/png', data: data.buffer }, null, 'owner')).toBeNull()
    expect(f.rpc).not.toHaveBeenCalled()
    expect(await readProjectFile({ item_id: 'item' }, 'owner', 'device', env)).toBeNull()
    expect((await readdir(tmpdir())).filter(name => name.startsWith('gugu-pasted-'))).toHaveLength(0)
  })
  it('reads the device\'s setting at each send, so a change applies to the next file', async () => {
    const f = fixture()
    f.uploads.mockResolvedValueOnce(true)
    expect(await f.publish('group', file, null, 'owner')).toBeNull()
    expect(await f.publish('group', file, null, 'owner')).toEqual(row)
    expect(f.uploads).toHaveBeenCalledTimes(2)
    expect(publishedPaths(f)).toHaveLength(1)
  })
  it('a setting that cannot be read stops the send loudly: nothing is published, nothing uploaded in its place', async () => {
    const f = fixture()
    f.uploads.mockRejectedValueOnce(new Error('settings unreachable'))
    await expect(f.publish('group', file, null, 'owner')).rejects.toThrow('settings unreachable')
    expect(f.rpc).not.toHaveBeenCalled()
  })
  it('plans by the same setting without publishing, and commits a message in the same publication RPC', async () => {
    const f = fixture(), message = { message_id: 'message', chat_id: 'group', sender_user_id: 'owner', file_name: file.name, to_user_ids: ['member'], caption: 'caption', read_only: true }
    await expect(f.publish.local()).resolves.toBe(true)
    await expect(fixture(true).publish.local()).resolves.toBe(false)
    expect(f.rpc).not.toHaveBeenCalled()
    const sent = await f.publish('group', { name: file.name, path: join(root, file.name), size: data.length, contentType: file.contentType }, null, 'owner', { message })
    expect(sent).toMatchObject({ ...row, message: { id: 'message', file_item_id: 'item' } })
    // The row is the folder's: its path is the file's place in the folder, never the path it was sent from.
    expect(sent?.path).toBe(row.path)
    // A file sent with its message goes where every attachment goes: the attachments folder, never the folder's top.
    expect(f.rpc.mock.calls.find(([name]) => name === 'workspace_mkdir_as')?.[1]).toEqual({ p_chat_id: 'group', p_as_user_id: 'owner', p_path: '附件' })
    expect(f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')?.[1]).toMatchObject({ p_message: message, p_parent: 'attachments-folder' })
  })
  it('sends several files with their messages as one send: one attachment_send, each file published from the store', async () => {
    const f = fixture(), messages = ['m1', 'm2'].map(id => ({ message_id: id, chat_id: 'group', sender_user_id: 'owner', file_name: file.name, send_group_id: 'send', send_group_size: 2 }))
    const sent = await f.publish.send('group', messages.map(message => ({ file: { name: file.name, path: join(root, file.name), size: data.length, contentType: file.contentType }, message })), 'owner')
    expect(sent).toHaveLength(2)
    expect(f.rpc.mock.calls.filter(([name]) => name === 'attachment_send')).toHaveLength(1)
    expect(f.rpc.mock.calls.find(([name]) => name === 'attachment_send')![1].p_files).toMatchObject(messages.map(message => ({ op: 'publish', p_message: message, p_parent: 'attachments-folder' })))
    expect(await fixture(true).publish.send('group', [], 'owner')).toBeNull()
  })
  it('publishes a file inside a project folder as its own copy: editing the original never changes what was sent', async () => {
    const f = fixture(), selected = { name: file.name, path: join(root, file.name), size: data.length, contentType: file.contentType }
    expect(await f.publish('group', selected, null, 'owner')).toEqual(row)
    expect(f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')?.[1]).toMatchObject({ p_sha: createHash('sha256').update(data).digest('hex'), p_size: data.length })
    const [path] = publishedPaths(f)
    expect(path).toMatch(/^\.gugu\/attachments\/[0-9a-f]{32}\/file\.bin$/)
    await writeFile(selected.path, 'edited afterwards')
    expect(await readFile(join(store, path))).toEqual(Buffer.from(data))
    for (const path of [join(home, 'secret'), '', 'relative/file.bin']) {
      await expect(f.publish('group', { ...selected, path }, null, 'owner')).rejects.toThrow()
    }
    await expect(f.publish('group', { ...selected, size: 4 }, null, 'owner')).rejects.toThrow('Selected file changed')
  })
  // An App's upload (an agent's new text, a page's pick) is bytes with a name: imported as a project-owned copy, like a
  // paste — never read as a project path named by its title (#719: workspace__create with content answered "not found").
  it.each(['a title nothing on disk is called', 'a same-name project file with other bytes', 'a name that climbs out'])('imports an App upload with %s from its own bytes', async (kind) => {
    const f = fixture(), name = kind.includes('nothing') ? '行程.md' : kind.includes('climbs') ? '../secret' : file.name
    if (kind.includes('other bytes')) await writeFile(join(root, file.name), new Uint8Array([9, 9, 9]))
    await f.publish('group', { ...file, name }, null, 'owner')
    const [path] = publishedPaths(f)
    expect(path).toMatch(/^\.gugu\/attachments\/[0-9a-f]{32}\/[^/]+$/)
    expect(await readFile(join(store, path))).toEqual(Buffer.from(data))
    expect(f.rpc.mock.calls.find(([call]) => call === 'file_device_publish')?.[1]).toMatchObject({ p_sha: createHash('sha256').update(data).digest('hex'), p_size: data.length })
    if (kind.includes('other bytes')) expect(await readFile(join(root, file.name))).toEqual(Buffer.from([9, 9, 9]))
    await expect(readFile(join(home, 'secret'))).rejects.toThrow()
  })
  // #719: an agent stores new content for a folder file — the same item, from the stamp it read.
  it('publishes new content for an existing file from the stamp it was read at', async () => {
    const f = fixture()
    expect(await f.publish('group', file, null, 'owner', { next: { itemId: 'existing', expectedAt: 'stamp-3' } })).toEqual(row)
    const publication = f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')?.[1]
    expect(publication).toMatchObject({ p_item: 'existing', p_expected_at: 'stamp-3' })
    expect(publication).not.toHaveProperty('p_expected')
  })
  it('does not invent local metadata when the account changes during publication', async () => {
    const f = fixture(), original = f.rpc.getMockImplementation()!
    f.rpc.mockImplementation(async (name, args) => { if (name === 'workspace_get_as') f.account('other'); return original(name, args) })
    await expect(f.publish('group', file, null, 'owner')).rejects.toThrow('account changed')
    // This device keeps no record of a file it published as another account.
    await expect(readFile(join(home, 'held-files.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

// Files are held by the device that sent them, found by device and path alone.
describe('devices keep what they send in their own store', () => {
  it('a device with no project bound to the chat keeps the file in its device store and names it', async () => {
    const f = fixture(false, { accountId: 'owner', deviceId: 'laptop' })
    expect(await f.publish('elsewhere', file, null, 'owner')).toEqual(row)
    const publication = f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')![1]
    expect(publication).toMatchObject({ p_chat: 'elsewhere', p_device: 'laptop', p_project: 'device-store', p_root: null })
    expect(await readFile(join(store, String(publication.p_path)))).toEqual(Buffer.from(data))
    expect(await readProjectFile({ item_id: 'item' }, 'owner', 'laptop', env)).toMatchObject({ host_device_id: 'laptop', host_project_id: 'device-store', host_root: null, chat_id: 'group' })
  })
  it('a bound device keeps it in its device store too, never in the project; new content is kept by whichever device writes it', async () => {
    const f = fixture()
    await f.publish('group', file, null, 'owner', { next: { itemId: 'item', expectedAt: 'stamp-1' } })
    const publication = f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')![1]
    expect(publication).toMatchObject({ p_project: 'device-store', p_device: 'device', p_expected_at: 'stamp-1' })
    expect(await readFile(join(store, String(publication.p_path)))).toEqual(Buffer.from(data))
    expect(await readdir(root)).toEqual([file.name])
    // Found by device and path alone: in its own store (no root).
    expect(await readProjectFile({ item_id: 'item' }, 'owner', 'device', env)).toMatchObject({ host_project_id: 'device-store', host_root: null, relative_path: publication.p_path })
    const other = fixture(false, { accountId: 'member', deviceId: 'laptop' })
    await other.publish('elsewhere', file, null, 'member', { next: { itemId: 'item', expectedAt: 'stamp-2' } })
    expect(other.rpc.mock.calls.find(([name]) => name === 'file_device_publish')![1]).toMatchObject({ p_project: 'device-store', p_device: 'laptop', p_expected_at: 'stamp-2' })
  })
  it('a conflict from a stale stamp is the ordinary one', async () => {
    const f = fixture()
    f.rpc.mockRejectedValueOnce(new Error('File revision conflict'))
    await expect(f.publish('group', file, null, 'owner', { next: { itemId: 'item', expectedAt: 'stamp-1' } })).rejects.toThrow('File revision conflict')
  })
})

// An image is looked at when its machine may be off: its preview goes up when it is published.
describe('a published image offers its preview', () => {
  const image = { name: 'shot.png', bytes: data.buffer, contentType: 'image/png' }
  const message = { message_id: 'message', chat_id: 'group', sender_user_id: 'owner', file_name: 'shot.png' }
  beforeEach(() => logged.warn.mockReset())
  it('offers the preview of an image it publishes, with or without a message', async () => {
    const f = fixture()
    await expect(f.publish('group', image, null, 'owner', { message })).resolves.toMatchObject({ message: { id: 'message' } })
    await f.publish('group', image, null, 'owner')
    await vi.waitFor(() => expect(f.preview).toHaveBeenCalledTimes(2))
    const [original, contentType, sha256] = f.preview.mock.calls[0]!
    expect(contentType).toBe('image/png')
    expect(sha256).toBe(f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')![1].p_sha)
    expect(createHash('sha256').update(new Uint8Array(await original.arrayBuffer())).digest('hex')).toBe(sha256)
  })
  it('publishes only once the preview is offered', async () => {
    const f = fixture()
    const offered: (() => void)[] = []
    f.preview.mockImplementation(() => new Promise<void>(resolve => { offered.push(resolve) }))
    const published = [f.publish('group', image, null, 'owner', { message }), f.publish('group', image, null, 'owner')]
    await vi.waitFor(() => expect(offered).toHaveLength(2))
    expect(f.rpc.mock.calls.filter(([name]) => name === 'attachment_send' || name === 'file_device_publish')).toEqual([])
    offered.forEach(resolve => resolve())
    await Promise.all(published)
  })
  it('offers nothing for another kind of file', async () => {
    const f = fixture()
    await f.publish('group', file, null, 'owner', { message: { ...message, file_name: file.name } })
    expect(f.preview).not.toHaveBeenCalled()
  })
  it('names an image\'s pixel size, read from its header, in its publication', async () => {
    const png = new Uint8Array(24); png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x06, 0x40, 0, 0, 0x01, 0x90])
    const f = fixture()
    await f.publish('group', { ...image, bytes: png.buffer }, null, 'owner', { message })
    await f.publish('group', image, null, 'owner', { message })
    const [sized, unread] = f.rpc.mock.calls.filter(([name]) => name === 'file_device_publish').map(([, args]) => args)
    expect(sized).toMatchObject({ p_width: 1600, p_height: 400 })
    expect(unread).not.toHaveProperty('p_width')
  })
  it('names a kept SVG\'s size as its root tag states it: one with only a viewBox is drawn 0×0 by a reader given none', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect/></svg>')
    const f = fixture()
    await f.publish('group', { name: 'diagram.svg', bytes: svg.buffer, contentType: 'image/svg+xml' }, null, 'owner', { message: { ...message, file_name: 'diagram.svg' } })
    expect(f.rpc.mock.calls.find(([name]) => name === 'file_device_publish')?.[1]).toMatchObject({ p_type: 'image/svg+xml', p_width: 400, p_height: 200 })
  })
  it('a refused offer is only logged: the image is still sent', async () => {
    const f = fixture()
    f.preview.mockRejectedValueOnce(new Error('preview refused'))
    await expect(f.publish('group', image, null, 'owner', { message })).resolves.toMatchObject({ message: { id: 'message' } })
    await vi.waitFor(() => expect(logged.warn).toHaveBeenCalledWith({ item: expect.any(String), error: 'Error: preview refused' }, 'image preview offer failed'))
  })
})
