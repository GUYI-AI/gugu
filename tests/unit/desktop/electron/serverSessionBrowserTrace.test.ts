import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { spawn } from '@gugu/core/local/childProcess'
import { describe, expect, it, vi } from 'vitest'
import { createServerSessionBrowser } from '../../../../apps/desktop/electron/session/main/core/browser/server-session-browser'

const { version } = vi.hoisted(() => ({ version: vi.fn<() => Promise<{ stdout: string; stderr: string }>>() }))
vi.mock('@gugu/core/local/state/agentFileBoundary', () => ({ requireAgentFileTreeAccess: async () => {} }))
vi.mock('@gugu/core/local/childProcess', async importOriginal => ({
  ...await importOriginal<typeof import('@gugu/core/local/childProcess')>(),
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: version }),
  spawn: vi.fn(),
}))

async function crash(stderrChunks: string[]) {
  const profile = await mkdtemp(join(tmpdir(), 'gugu-task-browser-trace-'))
  const stderr = new PassThrough()
  const requests = new PassThrough()
  const replies = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    pid: 120,
    stderr,
    stdio: [null, null, stderr, requests, replies],
    exitCode: null,
    signalCode: null as NodeJS.Signals | null,
  })
  const executable = { path: '/fixture-chrome', version: 'Chromium 158.0.8127.36' }
  version.mockResolvedValueOnce({ stdout: executable.version, stderr: '' })
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess)
  requests.on('data', (chunk: Buffer) => {
    const command = JSON.parse(chunk.toString().slice(0, -1))
    const result = ({
      'Target.createTarget': { targetId: 'test-page' },
      'Target.attachToTarget': { sessionId: 'test-session' },
      'Page.getFrameTree': { frameTree: { frame: { id: 'test-frame' } } },
      'Page.getNavigationHistory': { currentIndex: 0, entries: [] },
    } as Record<string, unknown>)[command.method] ?? {}
    queueMicrotask(() => replies.write(JSON.stringify({ id: command.id, result }) + '\0'))
  })
  const log = { info: vi.fn(), warn: vi.fn() }
  const browser = createServerSessionBrowser({ binary: () => executable.path, profile, log })
  try {
    await browser.pageFor('tab', undefined, new AbortController().signal)
    for (const chunk of stderrChunks) stderr.write(chunk)
    child.signalCode = 'SIGABRT'
    child.emit('exit', null, child.signalCode)
    await browser.dispose()
    return log
  } finally {
    for (const stream of [stderr, requests, replies]) stream.destroy()
    await rm(profile, { recursive: true, force: true })
  }
}

describe('task browser exit diagnostics', () => {
  it('logs how Chrome exited, with the tail of what it printed', async () => {
    const log = await crash(['x'.repeat(600), ' server crash detail\n'])
    expect(log.warn).toHaveBeenCalledWith('Task browser exited', {
      code: null, signal: 'SIGABRT', stderr: ('x'.repeat(600) + ' server crash detail').slice(-500),
    })
  })
})
