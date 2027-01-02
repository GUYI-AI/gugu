import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { createTurnRelay, findTurnRelay } from '../../../../apps/desktop/electron/server/turn-relay'
import { projectionRelay } from '../../../../apps/desktop/src/session/shared/extensions/projection-remote-rpc'

function fakeRelay() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  return child
}

describe('the desktop TURN relay for computers added over SSH', () => {
  it('starts once, gives it a login on stdin, reads its port, and starts anew with a new login after it ends', async () => {
    const children: ReturnType<typeof fakeRelay>[] = []
    const logins: { username: string; password: string }[] = []
    const relay = createTurnRelay({
      binary: () => '/bin/relay',
      log: vi.fn(),
      spawnRelay: () => {
        const child = fakeRelay()
        child.stdin.on('data', (chunk: Buffer) => logins.push(JSON.parse(chunk.toString())))
        children.push(child)
        return child as unknown as ChildProcessWithoutNullStreams
      },
    })
    const first = relay()
    const second = relay()
    children[0]!.stdout.write('456')
    children[0]!.stdout.write('78\n')
    const running = (await first)!
    expect(await second).toBe(running)
    expect(children).toHaveLength(1)
    expect(running.port).toBe(45678)
    expect(projectionRelay(running.server)).toEqual({ urls: 'turn:127.0.0.1:45678?transport=tcp', username: logins[0]!.username, credential: logins[0]!.password })
    children[0]!.emit('close', 1)
    const again = relay()
    children[1]!.stdout.write('45679\n')
    expect((await again)!.server.credential).not.toBe(running.server.credential)
  })

  it('answers null where it cannot run', async () => {
    expect(await createTurnRelay({ binary: () => null, log: vi.fn() })()).toBeNull()
    const child = fakeRelay()
    const relay = createTurnRelay({ binary: () => '/bin/relay', log: vi.fn(), spawnRelay: () => child as unknown as ChildProcessWithoutNullStreams })
    const starting = relay()
    child.emit('error', new Error('EACCES'))
    expect(await starting).toBeNull()
  })

  it('looks in the packaged resources, then in the build output of this platform', () => {
    const input = { env: {}, platform: 'win32' as const, arch: 'x64', isPackaged: false, resourcesPath: '/res', appPath: '/app' }
    const seen: string[] = []
    expect(findTurnRelay(input, (file) => { seen.push(file); return false })).toBeNull()
    expect(seen.join()).toContain('win-x64')
    expect(findTurnRelay({ ...input, env: { GUGU_TURN_RELAY_BIN: '/dev/relay' } }, () => true)).toBe('/dev/relay')
  })
})
