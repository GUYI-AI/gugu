import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const startAfterOutage = vi.fn<(_clear: () => void) => string[]>(() => [])
  const bootedSessionLife = vi.fn(() => ({ startAfterOutage }))
  const subscribeBackendRecovered = vi.fn((_listener: () => void) => {})
  const clearPlatformIssueBackoff = vi.fn()
  const info = vi.fn()
  const createLogger = vi.fn(() => ({ info }))
  let booted = false
  const globals = {
    subscribeBackendRecovered, clearPlatformIssueBackoff, createLogger, bootedSessionLife,
    state: { get sessionLifeBooted() { return booted } },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('installSessionBackendRecovery(() =>')
  const end = source.indexOf('handleShellChannel(SESSIONPAGE_SESSION_RELOAD_CHANNEL,', start)
  if (start < 0 || end < 0) throw new Error('Missing backend recovery wiring')
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/backend-outage-recovery-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const installSessionBackendRecovery = runInNewContext(`${outputText}\nexports.installSessionBackendRecovery`, {
    exports: {}, require: () => globals,
  })
  runInNewContext(source.slice(start, end), Object.assign(globals, { installSessionBackendRecovery }))
  const [recovered] = subscribeBackendRecovered.mock.calls[0]
  return { ...globals, startAfterOutage, recovered, info, finishBoot: () => { booted = true } }
}

describe('session recovery after a backend outage', () => {
  it('ignores recovery before session life has booted and reads it on demand afterwards', () => {
    const f = setup()
    expect(f.bootedSessionLife).not.toHaveBeenCalled()
    f.recovered()
    expect(f.bootedSessionLife).not.toHaveBeenCalled()
    f.finishBoot()
    f.recovered()
    expect(f.bootedSessionLife).toHaveBeenCalledTimes(1)
    expect(f.startAfterOutage).toHaveBeenCalledExactlyOnceWith(f.clearPlatformIssueBackoff)
    expect(f.info).not.toHaveBeenCalled()
  })

  it('logs the sessions that restart after connectivity returns', () => {
    const f = setup()
    f.finishBoot()
    f.startAfterOutage.mockReturnValueOnce(['restored-session'])
    f.recovered()
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('session-life')
    expect(f.info).toHaveBeenCalledExactlyOnceWith({ started: ['restored-session'] }, 'backend recovered; restarting failed sessions')
  })
})
