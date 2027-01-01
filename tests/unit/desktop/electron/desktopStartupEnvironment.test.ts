import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(options: {
  arg?: string; distribution?: string; env?: NodeJS.ProcessEnv; tier?: string; server?: boolean; platform?: string;
  packaged?: boolean; files?: string[];
} = {}) {
  const process = { env: { ...options.env }, platform: options.platform ?? 'darwin', resourcesPath: '/resources' }
  let directory = '/default-user-data'
  const app = {
    setPath: vi.fn((_key: string, value: string) => { directory = value }),
    getPath: () => directory,
    getAppPath: () => '/source-app',
    getVersion: () => '1.2.3',
    isPackaged: options.packaged ?? true,
  }
  const globals = {
    app, process, SERVER_MODE: options.server ?? false,
    getArgValue: () => options.arg,
    resolve: (name: string) => posix.resolve('/launch', name),
    enterUserDataDirectory: vi.fn(),
    configureOwnServer: vi.fn(),
    writeSharedUserDataPointer: vi.fn(),
    __GUGU_TIER__: options.tier ?? 'production',
    __GUGU_BUILD_DISTRIBUTION__: options.distribution ?? 'published',
    join: posix.join,
    dataPath: posix.join,
    dirname: posix.dirname,
    homedir: () => '/user',
    existsSync: (file: string) => options.files?.includes(file) ?? false,
    mkdirSync: vi.fn(),
    copyFileSync: vi.fn(),
    renameSync: vi.fn(),
    resolveGuguHome: () => '/user/.gugu',
    tierSuffix: (tier: string) => tier === 'production' ? '' : `-${tier}`,
    OWN_SERVER_ENV: 'GUGU_OWN_SERVER',
    console: { log: vi.fn() },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const dataStart = source.indexOf('configureDesktopUserData(SERVER_MODE')
  const dataEnd = source.indexOf('// @@@logging (#2382) - 日志要尽早起来', dataStart)
  const envStart = source.indexOf('configureDesktopRuntimeEnvironment(__GUGU_TIER__', dataEnd)
  const envEnd = source.indexOf('const hasSingleInstanceLock', envStart)
  if ([dataStart, dataEnd, envStart, envEnd].some(pos => pos < 0)) throw new Error('Missing desktop data and environment startup wiring')
  const { outputText } = ts.transpileModule(source.slice(dataStart, dataEnd) + source.slice(envStart, envEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-startup-environment.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const factory = runInNewContext(`${helperJs}\nexports`, {
    ...globals, exports: {}, require: () => globals,
  })
  runInNewContext(outputText, { ...globals, ...factory })
  return globals
}

describe('desktop startup environment', () => {
  it('passes the actual local Beta profile to its account hosts even when a parent set a different directory', () => {
    const { process } = setup({ arg: 'dev', tier: 'beta', distribution: 'local',
      env: { GUGU_DB_TARGET: 'shared-test', GUGU_USER_DATA_DIR: '/inherited' } })
    expect(process.env.GUGU_USER_DATA_DIR).toBe('/launch/dev')
  })

  it('resolves a CLI profile at launch, keeps it isolated and selects the packaged Windows executable', () => {
    const f = setup({
      arg: 'custom', env: { GUGU_USER_DATA_DIR: 'loses-to-cli', GUGU_APP_VERSION: 'stale' }, platform: 'win32',
      files: ['/resources/psmux-bundle/tmux.exe'], tier: 'beta',
    })
    expect(f.app.setPath).toHaveBeenCalledExactlyOnceWith('userData', '/launch/custom')
    expect(f.enterUserDataDirectory).toHaveBeenCalledExactlyOnceWith('/launch/custom')
    expect(f.writeSharedUserDataPointer).not.toHaveBeenCalled()
    expect(f.process.env).toMatchObject({
      GUGU_HOME: '/launch/custom/gugu-home',
      GUGU_TOOLS_HOME: '/launch/custom/gugu-home',
      GUGU_TMUX_BIN: '/resources/psmux-bundle/tmux.exe',
      GUGU_TMUX_SOCKET_LABEL: 'gugu-beta',
      GUGU_TIER: 'beta',
      GUGU_ACCOUNT_PROCESS_MODE: '1',
      GUGU_APP_VERSION: '1.2.3',
      GUGU_BUILD_DISTRIBUTION: 'published',
    })
    expect(f.renameSync).not.toHaveBeenCalled()
  })

  it('writes the default profile pointer and migrates a legacy home into the selected tier', () => {
    const f = setup({ files: ['/default-user-data/gugu-home', '/source-app/tmux-bundle/tmux'], tier: 'beta', packaged: false })
    expect(f.writeSharedUserDataPointer).toHaveBeenCalledExactlyOnceWith('/default-user-data')
    expect(f.mkdirSync).toHaveBeenCalledExactlyOnceWith('/user', { recursive: true })
    expect(f.renameSync).toHaveBeenCalledExactlyOnceWith('/default-user-data/gugu-home', '/user/.gugu-beta')
    expect(f.process.env.GUGU_HOME).toBe('/user/.gugu-beta')
    expect(f.process.env.GUGU_TOOLS_HOME).toBe('/user/.gugu-beta')
    expect(f.process.env.GUGU_TMUX_BIN).toBe('/source-app/tmux-bundle/tmux')
  })

  it('preserves explicit environment and keeps a server away from the desktop directory and pointer', () => {
    const f = setup({
      server: true, env: {
        GUGU_HOME: '/already-set', GUGU_TMUX_BIN: '/explicit', GUGU_TMUX_SOCKET_LABEL: 'dedicated', GUGU_TIER: 'override',
      },
    })
    expect(f.enterUserDataDirectory).not.toHaveBeenCalled()
    expect(f.writeSharedUserDataPointer).not.toHaveBeenCalled()
    expect(f.renameSync).not.toHaveBeenCalled()
    expect(f.process.env).toMatchObject({
      GUGU_HOME: '/already-set', GUGU_TMUX_BIN: '/explicit', GUGU_TMUX_SOCKET_LABEL: 'dedicated', GUGU_TIER: 'override',
      GUGU_APP_VERSION: '1.2.3', GUGU_BUILD_DISTRIBUTION: 'published',
    })
  })

  it('runs the Linux tmux from a copy under the Gugu home, put in place by rename', () => {
    const f = setup({ platform: 'linux', env: { GUGU_HOME: '/already-set' }, files: ['/resources/tmux-bundle/tmux'] })
    const copy = '/already-set/tmux-bundle/tmux'
    expect(f.process.env.GUGU_TMUX_BIN).toBe(copy)
    const [[from, temporary]] = f.copyFileSync.mock.calls
    expect(from).toBe('/resources/tmux-bundle/tmux')
    expect(temporary).not.toBe(copy)
    expect(f.renameSync).toHaveBeenCalledExactlyOnceWith(temporary, copy)
  })

  // "Restart to update" hands the new version the old one's environment: a released build's mount path, or our copy's.
  it('works out its own app paths in the window when the run before left some in the environment', () => {
    for (const left of ['/old-mount/resources/tmux-bundle/tmux', '/already-set/tmux-bundle/tmux']) {
      const f = setup({ platform: 'linux', files: ['/resources/tmux-bundle/tmux'], env: {
        GUGU_HOME: '/already-set', GUGU_TMUX_BIN: left, GUGU_MCP_STDIO_RELAY_ENTRY: '/old-mount/relay.mjs',
      } })
      expect(f.process.env.GUGU_TMUX_BIN).toBe('/already-set/tmux-bundle/tmux')
      expect(f.copyFileSync).toHaveBeenCalledExactlyOnceWith('/resources/tmux-bundle/tmux', expect.any(String))
      expect(f.process.env).not.toHaveProperty('GUGU_MCP_STDIO_RELAY_ENTRY')
    }
  })

  it('leaves a server-mode process the paths it was handed', () => {
    const handed = {
      GUGU_SERVER_MODE: '1', GUGU_HOME: '/account', GUGU_TMUX_BIN: '/window/tmux-bundle/tmux',
      GUGU_MCP_STDIO_RELAY_ENTRY: '/app/relay.mjs',
    }
    const f = setup({ server: true, platform: 'linux', env: handed, files: ['/resources/tmux-bundle/tmux'] })
    expect(f.process.env).toMatchObject(handed)
    expect(f.copyFileSync).not.toHaveBeenCalled()
  })

  // A typed server moves GUGU_HOME into its own folder; the programs stay in the computer's home (own-server-host.ts).
  it("keeps the programs in the computer's home on a typed server, whatever the run before left in the environment", () => {
    const own = {
      GUGU_OWN_SERVER: '{}', GUGU_HOME: '/data/own-server/0123456789abcdef/gugu-home',
      GUGU_TOOLS_HOME: '/data/own-server/0123456789abcdef/gugu-home',
    }
    expect(setup({ tier: 'beta', env: { ...own, GUGU_OWN_SERVER_LAUNCH_HOME: '' } }).process.env.GUGU_TOOLS_HOME).toBe('/user/.gugu-beta')
    expect(setup({ env: { ...own, GUGU_OWN_SERVER_LAUNCH_HOME: '/chosen' } }).process.env.GUGU_TOOLS_HOME).toBe('/chosen')
  })

  it('runs accounts in their own processes in every build', () => {
    for (const tier of ['production', 'beta', 'dev']) {
      expect(setup({ tier }).process.env.GUGU_ACCOUNT_PROCESS_MODE).toBe('1')
      expect(setup({ tier, env: { GUGU_ACCOUNT_PROCESS_MODE: '0' } }).process.env.GUGU_ACCOUNT_PROCESS_MODE).toBe('1')
    }
  })
})
