import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Auth = { userId: string; accessToken: string }
type ClientConfig = { baseUrl: string; accessToken: () => Promise<string>; anonKey: string }
const auth: Auth = { userId: 'owner', accessToken: 'token' }
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

function loadWechatWiring(serverMode = false) {
  const getAuth = vi.fn<() => Promise<Auth | null>>().mockResolvedValue(auth)
  const handOffLegacyWechat = vi.fn(async (_options: { client: ClientConfig | null }) => {})
  const warn = vi.fn()
  const globals = {
    desktopAuthProvider: () => ({ getAuth }),
    cloudComputerBaseUrl: vi.fn<() => string | null>().mockReturnValue('https://wechat.example.test'),
    cloudComputerEnabled: () => true,
    getSupabaseUrl: () => 'https://identity.example.test',
    getSupabaseAnonKey: () => 'anon',
    createChatChannelsClient: vi.fn((config: ClientConfig) => config),
    app: { getPath: () => '/fixture/userdata' },
    join,
    LegacyWechatStore: class {
      constructor(readonly path: string, readonly crypto: { decrypt: (bytes: Buffer) => string }) {}
    },
    safeStorage: { decryptString: (bytes: Buffer) => bytes.toString() },
    handOffLegacyWechat,
    createLogger: () => ({ warn }),
    process: { env: {} },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/wechat/handoff-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const kick = runInNewContext(`${outputText}\nexports.createWechatHandoffHost(options)`, {
    require: () => globals,
    exports: {},
    process: globals.process,
    options: { serverMode, desktopAuthProvider: globals.desktopAuthProvider },
    Error,
  }) as () => void
  return { kick, getAuth, warn, ...globals }
}

describe('legacy WeChat hand-off wiring', () => {
  it('skips servers and signed-out desktops', async () => {
    const server = loadWechatWiring(true)
    server.kick()
    await flush()
    expect(server.getAuth).not.toHaveBeenCalled()

    const desktop = loadWechatWiring()
    desktop.getAuth.mockResolvedValueOnce(null)
    desktop.kick()
    await flush()
    expect(desktop.handOffLegacyWechat).not.toHaveBeenCalled()
  })

  it('shares one in-flight migration and retries on the next kick after a failure', async () => {
    const f = loadWechatWiring()
    const attempt = Promise.withResolvers<void>()
    f.handOffLegacyWechat.mockReturnValueOnce(attempt.promise)
    f.kick()
    f.kick()
    await flush()
    expect(f.getAuth).toHaveBeenCalledOnce()
    expect(f.handOffLegacyWechat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      userId: 'owner', store: expect.objectContaining({ path: '/fixture/userdata/wechat-channel' }),
    }))
    await expect(f.handOffLegacyWechat.mock.calls[0]![0].client!.accessToken()).resolves.toBe('token')

    attempt.reject(new Error('offline'))
    await flush()
    expect(f.warn).toHaveBeenCalledWith({ error: 'offline' }, 'wechat hand-off crashed')
    f.cloudComputerBaseUrl.mockReturnValueOnce(null)
    f.kick()
    await flush()
    expect(f.handOffLegacyWechat).toHaveBeenLastCalledWith(expect.objectContaining({ client: null }))
    expect(f.handOffLegacyWechat).toHaveBeenCalledTimes(2)
  })
})
