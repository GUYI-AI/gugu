import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { runLink } from '../../../../apps/desktop/electron/server/link-cli'
import { runAgentHome } from '../../../../apps/desktop/electron/server/agent-home-cli'
import { runResume } from '../../../../apps/desktop/electron/server/resume-cli'
import { startSessionPtyAttachServer } from '../../../../apps/desktop/electron/session/main/core/pty/attach/start-attach-server'
import { sessionBrowserEnv, setServerBrowserHelpers } from '../../../../apps/desktop/electron/session/main/core/pty/server-browser-env'
import { FRAME, encodeJsonFrame } from '../../../../apps/desktop/electron/foundation/server/attach-protocol'

vi.mock('../../../../apps/desktop/electron/session/main/core/agents/agent-home-call', () => ({
  answerAgentHomeCall: async (op: { action: string }) => ({ result: op.action }),
}))
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('../../../../apps/desktop/electron/server/server-layout', () => ({
  readServerAccount: () => { throw new Error('a desktop CLI read the server inventory') },
}))

const io = () => ({ stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
afterEach(() => {
  setServerBrowserHelpers(null)
  vi.unstubAllEnvs()
})

it('passes the listening socket to session tools and speaks local link without SSH adoption, preamble or retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'local-link-'))
  vi.stubEnv('GUGU_SERVER_HOME', join(root, 'account-processes'))
  vi.stubEnv('GUGU_SERVER_ACCOUNT', 'A')
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop')
  const resume = vi.fn()
  const { server, socketPath } = await startSessionPtyAttachServer(join(root, 'accounts', 'A'), {
    link: send => ({ handle: message => send({ account: 'A', message }), dispose() {} }), resume,
  })
  try {
    const env = sessionBrowserEnv('s')
    expect(env.GUGU_ACCOUNT_SOCKET).toBe(socketPath)
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
    expect(await runResume(['--account', 'A'], io())).toBe(0)
    expect(resume).toHaveBeenCalledOnce()
    const home = io()
    expect(await runAgentHome(['status'], home)).toBe(0)
    expect(JSON.parse(home.stdout.read().toString())).toBe('status')
    expect(await runLink(['--account', 'B'], io())).toBe(5)
    expect(await runLink(['--adopt-ssh'], io())).toBe(2)
    const streams = io()
    streams.stdout.once('data', () => streams.stdin.end())
    streams.stdin.write(encodeJsonFrame(FRAME.message, { id: 1 }))
    const bytes: Buffer[] = []
    streams.stdout.on('data', chunk => bytes.push(chunk))
    expect(await runLink([], streams)).toBe(0)
    expect(Buffer.concat(bytes)).toEqual(encodeJsonFrame(FRAME.message, { account: 'A', message: { id: 1 } }))
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
  const retryWhileWaiting = vi.fn(() => { throw new Error('unexpected retry') })
  expect(await runLink([], io(), { retryWhileWaiting })).toBe(3)
  expect(retryWhileWaiting).not.toHaveBeenCalled()
  vi.stubEnv('GUGU_ACCOUNT_SOCKET', undefined)
  expect(await runLink([], io())).toBe(5)
})
