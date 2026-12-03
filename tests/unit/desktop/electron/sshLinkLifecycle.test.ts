import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth'
import { describe, expect, it, vi } from 'vitest'
import {
  encodeDataFrame, encodeJsonFrame, FRAME, LINK_PROTOCOL_MARK, LINK_READY_MARK,
} from '../../../../apps/desktop/electron/foundation/server/attach-protocol'
import { createSshLinkManager } from '../../../../apps/desktop/electron/server/ssh-link'

function harness() {
  const children: ReturnType<typeof child>[] = []
  const onClosed = vi.fn()
  const onData = vi.fn()
  const onMessage = vi.fn()
  function child() {
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    })
  }
  const manager = createSshLinkManager({
    machineFor: async () => ({ target: { destination: 'fixture@host.example.test', display: 'fixture@host.example.test', port: 22 }, accountUserId: 'fixture' }),
    controlPath: () => null,
    onClosed,
    onData,
    onMessage,
    spawnSsh: () => {
      const proc = child()
      children.push(proc)
      return proc as unknown as ChildProcessWithoutNullStreams
    },
  })
  return { children, manager, onClosed, onData, onMessage }
}

describe('SSH link lifecycle', () => {
  it('ignores the late close from a manually closed child after the same device reconnects', async () => {
    const { children, manager, onClosed } = harness()
    const first = manager.open('remote')
    await vi.waitFor(() => expect(children).toHaveLength(1))
    const old = children[0]!
    old.stdout.write(`${LINK_READY_MARK}\n`)
    await expect(first).resolves.toEqual({ ok: true })
    manager.close('remote')
    expect(old.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')

    const replacement = manager.open('remote')
    await vi.waitFor(() => expect(children).toHaveLength(2))
    const current = children[1]!
    current.stdout.write(`${LINK_READY_MARK}\n`)
    await expect(replacement).resolves.toEqual({ ok: true })

    old.emit('close', 255)
    expect(onClosed).not.toHaveBeenCalled()
    expect(manager.isOpen('remote')).toBe(true)
    expect(manager.openDeviceIds()).toEqual(['remote'])

    current.emit('close', 255)
    expect(onClosed).toHaveBeenCalledExactlyOnceWith('remote', expect.objectContaining({ reason: 'unreachable' }))
    expect(manager.openDeviceIds()).toEqual([])
  })

  it('waits for a split ready marker and dispatches the buffered binary and JSON frames separately', async () => {
    const { children, manager, onData, onMessage } = harness()
    const opening = manager.open('remote')
    await vi.waitFor(() => expect(children).toHaveLength(1))
    const proc = children[0]!
    const ready = Buffer.from(`${LINK_READY_MARK}\n`)
    proc.stdout.write(Buffer.concat([
      Buffer.from(`login banner\n${LINK_PROTOCOL_MARK} ${REMOTE_PROTOCOL_VERSION}\n`),
      ready.subarray(0, 3),
    ]))
    expect(manager.isOpen('remote')).toBe(false)
    expect(onData).not.toHaveBeenCalled()
    expect(onMessage).not.toHaveBeenCalled()

    const bytes = Buffer.from([0, 2, 255])
    proc.stdout.write(Buffer.concat([
      ready.subarray(3),
      encodeDataFrame('fixture-stream', 42, bytes),
      encodeJsonFrame(FRAME.message, { status: 'ok' }),
    ]))
    await expect(opening).resolves.toEqual({ ok: true })
    expect(manager.protocol('remote')).toBe(REMOTE_PROTOCOL_VERSION)
    expect(onData).toHaveBeenCalledExactlyOnceWith('remote', { stream: 'fixture-stream', offset: 42, bytes })
    expect(onMessage).toHaveBeenCalledExactlyOnceWith('remote', { status: 'ok' })
    manager.close('remote')
  })
})
