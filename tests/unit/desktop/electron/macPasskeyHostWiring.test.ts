import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function install(options: { packaged?: boolean; profile?: boolean; platform?: string } = {}) {
  const showMessageBox = vi.fn(async () => ({ response: 1 }))
  const app = { configureWebAuthn: vi.fn(), isPackaged: options.packaged ?? true, on: vi.fn() }
  const session = { defaultSession: { on: vi.fn() } }
  const contents = { isDestroyed: () => false }
  const owner = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false }
  const fromWebContents = vi.fn(() => owner)
  const emdashVisibleHostOfPage = vi.fn<() => typeof owner | null | undefined>()
  const handle = vi.fn()
  const createSelectAccountHandler = vi.fn((_options: {
    parentFor: (frame: object) => typeof owner | null
    copy: () => string
    ask: (parent: typeof owner, setup: object) => Promise<number>
  }) => handle)
  let reason = 'first-language'
  const globals = {
    app, session, dirname: posix.dirname, join: posix.join,
    existsSync: vi.fn(() => options.profile ?? true),
    readFileSync: vi.fn(() => 'fake-profile'),
    createSelectAccountHandler,
    webAuthnKeychainGroup: (value: string | null) => value ? 'app.keychain.group' : null,
    process: { platform: options.platform ?? 'darwin', execPath: '/app/MacOS/Gugu' },
    createLogger: () => ({ info: vi.fn(), warn: vi.fn() }),
    hostCopy: () => ({ webAuthn: { touchIdReason: reason, chooseAccount: reason } }),
    loadEmdashBridge: () => ({ emdashVisibleHostOfPage }),
    BrowserWindow: { fromWebContents },
    webContents: { fromFrame: () => contents },
    dialog: { showMessageBox },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('function enableMacTouchIdPasskeys()')
  const end = source.indexOf('/**\n * 连着崩到上限', start)
  if (start < 0 || end < 0) throw new Error('Missing macOS passkey host wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\nenableMacTouchIdPasskeys()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(outputText, globals)
  return { ...globals, showMessageBox, handle, owner, emdashVisibleHostOfPage, setReason(text: string) { reason = text } }
}

describe('macOS passkey host wiring', () => {
  it('checks the packaged profile before configuring the native session', () => {
    const absent = install({ profile: false })
    expect(absent.existsSync).toHaveBeenCalledExactlyOnceWith('/app/embedded.provisionprofile')
    expect(absent.readFileSync).not.toHaveBeenCalled()
    expect(absent.app.configureWebAuthn).not.toHaveBeenCalled()
    expect(absent.session.defaultSession.on).not.toHaveBeenCalled()
    const development = install({ packaged: false })
    const linux = install({ platform: 'linux' })
    expect(development.existsSync).not.toHaveBeenCalled()
    expect(linux.existsSync).not.toHaveBeenCalled()
  })

  it('uses the visible parent, fresh picker copy and one handler for default and future sessions', async () => {
    const f = install()
    expect(f.readFileSync).toHaveBeenCalledExactlyOnceWith('/app/embedded.provisionprofile', 'latin1')
    expect(f.app.configureWebAuthn).toHaveBeenCalledExactlyOnceWith({
      touchID: { keychainAccessGroup: 'app.keychain.group', promptReason: 'first-language' },
    })
    const [picker] = f.createSelectAccountHandler.mock.calls[0]
    const frame = {}
    f.emdashVisibleHostOfPage.mockReturnValueOnce(null)
    expect(picker.parentFor(frame)).toBeNull()
    expect(f.BrowserWindow.fromWebContents).not.toHaveBeenCalled()
    expect(picker.parentFor(frame)).toBe(f.owner)
    f.setReason('second-language')
    expect(picker.copy()).toBe('second-language')
    await expect(picker.ask(f.owner, { message: 'choose' })).resolves.toBe(1)
    expect(f.showMessageBox).toHaveBeenCalledExactlyOnceWith(f.owner, { message: 'choose', type: 'question', defaultId: 0 })
    const select = f.session.defaultSession.on.mock.calls[0][1]
    const created = { on: vi.fn() }
    expect(f.app.on.mock.calls[0][0]).toBe('session-created')
    f.app.on.mock.calls[0][1](created)
    expect(created.on).toHaveBeenCalledExactlyOnceWith('select-webauthn-account', select)
    const callback = vi.fn()
    select({}, { host: 'test' }, callback)
    expect(f.handle).toHaveBeenCalledExactlyOnceWith({ host: 'test' }, callback)
  })
})
