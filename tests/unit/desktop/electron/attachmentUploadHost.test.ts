import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createFileSink } from '@gugu/core/local/files/fileSnapshots'
import { attachmentDownloadName } from '@gugu/core/shared/attachmentDownloadName.mjs'
import { createAttachmentUploadHost } from '../../../../apps/desktop/electron/attachmentUploadHost'

it('declares and finishes a picked byte-backed attachment with a long Chinese filename', async () => {
  const home = await mkdtemp(join(tmpdir(), 'picked-upload-'))
  const name = `${'新版本发布验收记录附录甲'.repeat(6)}-12345678901234567890123.txt`
  const content = new TextEncoder().encode('合成的附件正文')
  const sha256 = createHash('sha256').update(content).digest('hex')
  const staging_key = 'direct/fixture/permit'
  const nameOnDisk = attachmentDownloadName(name)
  const folder = join(home, 'file-store', sha256.slice(0, 32))
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const route = new URL(String(input)).pathname.split('/').at(-1)
    if (route === 'upload') return Response.json({ staging_key, status: 'stored' })
    if (route === 'finish') {
      expect(JSON.parse(String(init?.body))).toMatchObject({ staging_key, file_name: name, message_id: 'message-1' })
      return Response.json({})
    }
    throw new Error(`Unexpected attachment route: ${route}`)
  })
  const host = createAttachmentUploadHost({
    account: async () => ({ id: 'owner', home, endpoint: async () => ({ supabaseUrl: 'https://fixture.invalid', anonKey: 'dummy', token: 'dummy', fetch }) }),
    progress: vi.fn(), warn: vi.fn(),
  })
  try {
    const picked = join(home, name)
    await writeFile(picked, content, { flag: 'wx' })
    const data = Uint8Array.from(await readFile(picked)).buffer
    expect([...name]).toHaveLength(100)
    expect(Buffer.byteLength(name)).toBe(244)
    expect(Buffer.byteLength(nameOnDisk)).toBe(199)
    const { declared, uploaded } = await host.declare({
      file: { path: '', name, size: content.length, contentType: 'text/plain', data },
      chatId: 'chat-1', as: 'owner', messageId: 'message-1',
    })
    expect(declared).toEqual({ staging_key, sha256, size_bytes: content.length })
    await uploaded
    expect(await readFile(join(folder, nameOnDisk))).toEqual(Buffer.from(content))
    expect(await readdir(folder)).toEqual([nameOnDisk])
    if (process.platform !== 'win32') expect((await stat(join(folder, nameOnDisk))).mode & 0o777).toBe(0o444)
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally {
    host.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('marks a stopped transfer it says again on resume, so a reloaded page does not announce it', async () => {
  const home = await mkdtemp(join(tmpdir(), 'replayed-upload-'))
  const content = new TextEncoder().encode('合成的附件正文')
  const fetch = vi.fn<typeof globalThis.fetch>(async input => {
    const route = new URL(String(input)).pathname.split('/').at(-1)
    if (route === 'upload') return Response.json({ staging_key: 'direct/fixture/permit', status: 'stored' })
    return Response.json({ error: 'refused' }, { status: 413 })
  })
  const progress = vi.fn()
  const host = createAttachmentUploadHost({
    account: async () => ({ id: 'owner', home, endpoint: async () => ({ supabaseUrl: 'https://fixture.invalid', anonKey: 'dummy', token: 'dummy', fetch }) }),
    progress, warn: vi.fn(),
  })
  try {
    const { uploaded } = await host.declare({
      file: { path: '', name: 'notes.txt', size: content.length, contentType: 'text/plain', data: Uint8Array.from(content).buffer },
      chatId: 'chat-1', as: 'owner', messageId: 'message-1',
    })
    await expect(uploaded).rejects.toThrow()
    const stopped = progress.mock.lastCall![0]
    expect(stopped).toMatchObject({ messageId: 'message-1', failed: true })
    expect(stopped.replay).toBeUndefined()
    progress.mockClear()
    await host.resume().catch(() => {})
    expect(progress.mock.calls[0]![0]).toEqual({ ...stopped, replay: true })
  } finally {
    host.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps simultaneous destination sinks private until commit, and abort removes only its own staging file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attachment-sink-'))
  const first = join(directory, 'first.part'), second = join(directory, 'second.part')
  const content = new TextEncoder().encode('验证临时文件')
  try {
    const [committing, aborting] = await Promise.all([
      createFileSink(directory, content.length, first), createFileSink(directory, content.length, second),
    ])
    try {
      await Promise.all([committing.write(content), aborting.write(content.subarray(1))])
      expect(await readdir(directory)).toHaveLength(2)
      await expect(readFile(first)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(readFile(second)).rejects.toMatchObject({ code: 'ENOENT' })
      await aborting.abort()
      expect(await readdir(directory)).toHaveLength(1)
      await committing.commit()
      expect(await readdir(directory)).toEqual(['first.part'])
      expect(await readFile(first)).toEqual(Buffer.from(content))
    } finally {
      await Promise.all([committing.abort(), aborting.abort()])
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('streams a session attachment with the current account and places only its issued key', async () => {
  const report = vi.fn()
  const data = new Uint8Array([1, 2, 3]).buffer
  const upload = vi.fn(async (_url, init, onProgress) => {
    expect(new Uint8Array(await init.body.arrayBuffer())).toEqual(new Uint8Array(data))
    onProgress({ loaded: 3, total: 3 })
    return { status: 200 }
  })
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const args = JSON.parse(String(init?.body))
    if (String(input).endsWith('/upload')) return Response.json({ staging_key: 'direct/owner/key', method: 'PUT',
      url: 'https://storage.invalid/object', fields: {}, max_bytes: 3 })
    expect(String(input)).toMatch(/\/place$/)
    expect(args).toMatchObject({ staging_key: 'direct/owner/key', chat_id: 'room', as_user_id: 'owner', folder: '附件', file_name: 'a.bin' })
    return Response.json({ item: { id: 'placed', filename: 'a.bin' } })
  })
  const host = createAttachmentUploadHost({
    account: async () => ({ id: 'owner', home: tmpdir(), endpoint: async () => ({ supabaseUrl: 'https://fixture.invalid', anonKey: 'dummy', token: 'dummy', fetch, upload }) }),
    progress: vi.fn(), warn: vi.fn(),
  })
  const request = { id: 'test', chatId: 'room', owner: 'owner', file: { path: '', name: 'a.bin', contentType: 'application/octet-stream', size: 3, data } }
  const signal = new AbortController().signal
  await expect(host.place({ ...request, owner: 'other' }, signal, report)).rejects.toThrow('account changed')
  expect(fetch).not.toHaveBeenCalled()
  expect(await host.place(request, signal, report)).toEqual({ id: 'placed', filename: 'a.bin' })
  expect(report).toHaveBeenCalledWith({ id: 'test', loaded: 3, total: 3 })
  expect(upload).toHaveBeenCalledOnce()
})
