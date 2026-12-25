/**
 * Accounts in their own processes (design §16.3): the account process asks the window of this computer what only the
 * screen answers (open an App, open a link's target, where the task list has a session) over the window's own link.
 * Real sockets on both ends: the account process's attach server and the window's link manager.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serveAttachConnection } from '../../../../apps/desktop/electron/session/main/core/pty/attach/attach-server'
import { createDeviceLinkHost } from '../../../../apps/desktop/electron/server/device-link-host'
import { callAccountApp } from '../../../../apps/desktop/electron/server/account-app-calls'
import { callWindow, onWindowAttached } from '../../../../apps/desktop/electron/server/window-calls'
import { registerSshLinkIpc } from '../../../../apps/desktop/electron/server/ssh-link-ipc'
import { encodeJsonFrame, FRAME, FrameDecoder } from '../../../../apps/desktop/electron/foundation/server/attach-protocol'
import type { DeviceRpcHandlers } from '../../../../packages/core/src/cloud/deviceRpcResponder'

const DEVICE = 'account-device'
// vitest.config.ts runs with no test timeout: a call that is never answered must fail its own case, not hang the job.
const TIMEOUT = 5000
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function accountProcess(handlers: DeviceRpcHandlers = {}, answerApp?: Parameters<typeof createDeviceLinkHost>[0]['answerApp']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-calls-'))
  const socketPath = path.join(dir, 'a.sock')
  const link = createDeviceLinkHost({ ...(answerApp ? { answerApp } : {}), userId: () => 'owner', createHandlers: () => ({ handlers, dispose: () => undefined }) })
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    serveAttachConnection(socket, { warn: () => undefined, link })
  })
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
  cleanups.push(async () => {
    server.close()
    // The account process hears the window's link go on its socket's close.
    await Promise.all([...sockets].map(socket => socket.closed || new Promise((resolve) => socket.once('close', resolve).destroy())))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { socketPath, dropLinks: () => { for (const socket of sockets) socket.destroy() } }
}

const ACCOUNT = 'account-a'

/** `shown`: the window shows this account process's account; `account`: which account process of this computer the link is. */
function windowOf(socketPath: string, answerWindowCall?: (method: string, params: unknown, account: string) => Promise<unknown>,
  shown = () => true, account: () => string | null = () => ACCOUNT, accountLinkLost?: (account: string) => void) {
  const forwarded: unknown[] = []
  const links = registerSshLinkIpc({
    ipcMain: { handle: () => undefined } as never,
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (_channel: string, payload: unknown) => forwarded.push(payload) } }) as never,
    store: { list: () => [], onChange: () => () => undefined } as never,
    currentUserId: async () => 'owner',
    localAccountSocket: (deviceId) => (deviceId === DEVICE && shown() ? socketPath : null),
    localAccountOf: (deviceId) => (deviceId === DEVICE ? account() : null),
    ...(answerWindowCall ? { answerWindowCall } : {}),
    ...(accountLinkLost ? { accountLinkLost } : {}),
  })
  cleanups.push(() => links.closeAll())
  return { links, forwarded }
}

describe('the account process asks the window of this computer', () => {
  it('answers App requests on the local socket without exposing calls or replies to the renderer', async () => {
    const { socketPath } = await accountProcess({}, async input => input.kind)
    const { links, forwarded } = windowOf(socketPath, undefined, () => true, () => 'owner')
    expect(await links.open(DEVICE)).toEqual({ ok: true })
    const home = { accountId: 'owner', deviceId: DEVICE, down: false }
    await expect(callAccountApp(links, home, { accountId: 'owner', kind: 'roster' })).resolves.toBe('roster')
    await expect(callAccountApp(links, home, { accountId: 'other', kind: 'roster' })).rejects.toThrow('No local')
    await expect(callAccountApp(links, home, { accountId: 'owner', kind: 'folder', deviceId: 'other', path: os.tmpdir() })).rejects.toThrow('another computer')
    expect(forwarded).toEqual([])
  }, TIMEOUT)

  it('fails an outstanding App request on disconnection without replaying it', async () => {
    const waiting = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const { socketPath, dropLinks } = await accountProcess({}, async () => { started.resolve(); await waiting.promise })
    const { links } = windowOf(socketPath, undefined, () => true, () => 'owner')
    expect(await links.open(DEVICE)).toEqual({ ok: true })
    const answer = callAccountApp(links, { accountId: 'owner', deviceId: DEVICE, down: false }, { accountId: 'owner', kind: 'roster' })
    await started.promise
    dropLinks()
    await expect(answer).rejects.toThrow('disconnected')
    waiting.resolve()
  }, TIMEOUT)

  it('sends pending partition cleanup only when the local window attaches', async () => {
    const { socketPath } = await accountProcess()
    const calls: unknown[] = []
    const { links, forwarded } = windowOf(socketPath, async (method, params, account) => {
      calls.push([method, params, account])
      return true
    })
    const params = { kind: 'clear', appId: 'demo' }
    const done = Promise.withResolvers<unknown>()
    const off = onWindowAttached(() => { void callWindow('appPage', params).then(done.resolve, done.reject) })
    try {
      expect(calls).toEqual([])
      expect(await links.open(DEVICE)).toEqual({ ok: true })
      await expect(done.promise).resolves.toBe(true)
      expect(calls).toEqual([['appPage', params, ACCOUNT]])
      expect(forwarded).toEqual([])
    } finally { off() }
  }, TIMEOUT)

  it('reaches the window over its link and gets its answer; the call never reaches the page as a message', async () => {
    const { socketPath } = await accountProcess()
    const asked: unknown[] = []
    const { links, forwarded } = windowOf(socketPath, async (method, params, account) => {
      asked.push([method, params, account])
      return method === 'listedSession' ? 'project-1' : { kind: 'app', extensionId: 'notes' }
    })
    expect(await links.open(DEVICE)).toEqual({ ok: true })
    const command = { origin: null, action: { kind: 'openApp', extensionId: 'notes' } }
    await expect(callWindow('act', command)).resolves.toEqual({ kind: 'app', extensionId: 'notes' })
    await expect(callWindow('listedSession', { sessionId: 's-1', hint: { deviceId: 'other' } })).resolves.toBe('project-1')
    expect(asked).toEqual([['act', command, ACCOUNT], ['listedSession', { sessionId: 's-1', hint: { deviceId: 'other' } }, ACCOUNT]])
    expect(forwarded).toEqual([])
  }, TIMEOUT)

  it('refuses an answer too large for the link instead of ending the link', async () => {
    const { socketPath } = await accountProcess()
    const lost: string[] = []
    const { links } = windowOf(socketPath, async (_method, params) => params === 'large' ? 'x'.repeat(8 * 1024 * 1024) : 'small', undefined, undefined, (account) => lost.push(account))
    await links.open(DEVICE)
    await expect(callWindow('act', 'large')).rejects.toMatchObject({ code: 'answer_too_large' })
    await expect(callWindow('act', 'next')).resolves.toBe('small')
    expect(lost).toEqual([])
  }, TIMEOUT)

  it('says which account\'s link is gone, so what it was lent is taken back', async () => {
    const { socketPath, dropLinks } = await accountProcess()
    const lost = Promise.withResolvers<string>()
    const { links } = windowOf(socketPath, async () => true, undefined, undefined, lost.resolve)
    await links.open(DEVICE)
    await callWindow('computerPage', {})
    dropLinks()
    await expect(lost.promise).resolves.toBe(ACCOUNT)
  }, TIMEOUT)

  it('carries the window\'s failure back with its code', async () => {
    const { socketPath } = await accountProcess()
    const { links } = windowOf(socketPath, async () => { throw Object.assign(new Error('Renderer not ready'), { code: 'unavailable' }) })
    await links.open(DEVICE)
    await expect(callWindow('act', {})).rejects.toMatchObject({ code: 'unavailable', message: 'Renderer not ready' })
  }, TIMEOUT)

  it('fails at once as window_absent with no window link, and when the link goes before it answers', async () => {
    await expect(callWindow('act', {})).rejects.toMatchObject({ code: 'window_absent' })
    const { socketPath, dropLinks } = await accountProcess()
    const { links } = windowOf(socketPath, () => new Promise(() => undefined))
    await links.open(DEVICE)
    const pending = callWindow('act', {})
    dropLinks()
    await expect(pending).rejects.toMatchObject({ code: 'window_absent' })
    await expect(callWindow('act', {})).rejects.toMatchObject({ code: 'window_absent' })
  }, TIMEOUT)

  it('never asks a link that is not this computer\'s window (another desktop over `gugu-server link`)', async () => {
    const { socketPath } = await accountProcess()
    const remote = net.connect(socketPath)
    cleanups.push(() => remote.destroy())
    const frames: number[] = []
    const decoder = new FrameDecoder()
    const answered = Promise.withResolvers<void>()
    remote.on('data', (chunk: Buffer) => { for (const frame of decoder.push(chunk)) { frames.push(frame.type); answered.resolve() } })
    remote.write(encodeJsonFrame(FRAME.link, { v: 1 }))
    await answered.promise
    expect(frames).toEqual([FRAME.link])
    await expect(callWindow('act', {})).rejects.toMatchObject({ code: 'window_absent' })
    expect(frames).toEqual([FRAME.link])
  }, TIMEOUT)

  it('refuses at once a call from an account process of this computer that the window does not show (switched to another account)', async () => {
    const { socketPath } = await accountProcess()
    let shown = true
    const asked: unknown[] = []
    const { links, forwarded } = windowOf(socketPath, async (method) => { asked.push(method); return 'answered' }, () => shown)
    await links.open(DEVICE)
    // The window switched to another account: this one's process keeps running, and its link stays open.
    shown = false
    await expect(callWindow('appIcon', { base64: 'YQ==', pixels: 32 })).rejects.toMatchObject({ code: 'account_not_shown' })
    await expect(callWindow('password', { op: 'list' })).rejects.toMatchObject({ code: 'account_not_shown' })
    await expect(callWindow('act', { origin: null, action: { kind: 'openApp', extensionId: 'notes' } })).rejects.toMatchObject({ code: 'account_not_shown' })
    expect(asked).toEqual([])
    expect(forwarded).toEqual([])
  }, TIMEOUT)

  it('a window call on a link that is no account process of this computer is an ordinary message for the page', async () => {
    const { socketPath } = await accountProcess()
    let account: string | null = ACCOUNT
    const asked: unknown[] = []
    const { links, forwarded } = windowOf(socketPath, async (method) => { asked.push(method); return 'answered' }, () => account !== null, () => account)
    await links.open(DEVICE)
    // The same link stops being this computer's account process (as a remote machine's link never is one).
    account = null
    const pending = callWindow('act', { origin: null, action: { kind: 'openApp', extensionId: 'notes' } })
    const settled = pending.then(() => 'answered', (error: { code?: string }) => error.code)
    await vi.waitUntil(() => forwarded.length > 0, { timeout: TIMEOUT })
    expect(asked).toEqual([])
    expect(forwarded).toEqual([expect.objectContaining({ deviceId: DEVICE, message: expect.objectContaining({ payload: expect.objectContaining({ type: 'window.call', method: 'act' }) }) })])
    links.closeAll()
    expect(await settled).toBe('window_absent')
  }, TIMEOUT)
  // The session host refuses another computer what belongs to the screen showing the page (device-session-host.ts
  // remoteInvokePolicy); its handlers tell the two apart by this mark, set from the link's hello alone.
  it('marks a request as asked by this computer\'s window only on the window\'s own link', async () => {
    const { socketPath } = await accountProcess({ 'fixture.asker': (_payload, ctx) => ({ result: { window: ctx.window ?? null } }) })
    async function ask(hello: Record<string, unknown>) {
      const socket = net.connect(socketPath)
      cleanups.push(() => socket.destroy())
      const decoder = new FrameDecoder()
      const answered = new Promise<unknown>((resolve) => socket.on('data', (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          if (frame.type !== FRAME.message) continue
          const reply = (JSON.parse(frame.payload.toString('utf8')) as { payload?: { result?: unknown } }).payload
          if (reply?.result) resolve(reply.result)
        }
      }))
      socket.write(encodeJsonFrame(FRAME.link, hello))
      socket.write(encodeJsonFrame(FRAME.message, { type: 'broadcast', event: 'broadcast', payload: { type: 'fixture.asker', request_id: `r-${hello.window ? 'w' : 'o'}`, user_id: 'owner', payload: null } }))
      return answered
    }
    expect(await ask({ v: 1, window: true })).toEqual({ window: true })
    expect(await ask({ v: 1 })).toEqual({ window: null })
  }, TIMEOUT)
})
