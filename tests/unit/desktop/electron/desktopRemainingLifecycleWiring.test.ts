import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const directory = new URL('../../../../apps/desktop/electron/', import.meta.url)
function factoryCall(file: string, name: string, args: string) {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, directory), 'utf8'), ts.ScriptTarget.ESNext, true)
  const factory = source.statements.find(statement =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === name)
  if (!factory) throw new Error(`Missing lifecycle factory: ${name}`)
  return ts.transpileModule(`${factory.getText(source)}
;${name}(${args})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
}

const identity = factoryCall('desktop-auth-session-ports.ts', 'createDesktopIdentityPausePorts',
  '() => sessionLifeBooted ? bootedSessionLife() : null')
const tunnel = factoryCall('desktop-exit-lifecycle.ts', 'createDesktopRemoteTunnelReaper',
  '() => closeTunnelMachines, () => serverTunnelHost.currentEndpoint()')

it('pauses and resumes account migration only through the booted session lifecycle', async () => {
  const pauseForIdentityMigration = vi.fn(async () => {})
  const resumeAfterIdentityMigration = vi.fn(async () => {})
  const bootedSessionLife = vi.fn(() => ({ pauseForIdentityMigration, resumeAfterIdentityMigration }))
  const globals = { exports: {}, sessionLifeBooted: false, bootedSessionLife }
  const wiring: { pause(owner: string): Promise<void>; resume(owner: string): Promise<void> } =
    runInNewContext(identity, globals)

  await wiring.pause('owner')
  await wiring.resume('owner')
  expect(bootedSessionLife).not.toHaveBeenCalled()
  globals.sessionLifeBooted = true
  await wiring.pause('owner')
  await wiring.resume('owner')

  expect(pauseForIdentityMigration).toHaveBeenCalledExactlyOnceWith('owner')
  expect(resumeAfterIdentityMigration).toHaveBeenCalledExactlyOnceWith('owner')
})

it('reads the tunnel endpoint after closing links and can stop the endpoint on its own', () => {
  const trace: string[] = []
  const first = { stop: vi.fn() }
  const live = { stop: vi.fn(() => trace.push('stop endpoint')) }
  let endpoint = first
  const globals = {
    exports: {},
    closeTunnelMachines: (() => { trace.push('close links'); endpoint = live }) as (() => void) | null,
    serverTunnelHost: { currentEndpoint: () => endpoint },
  }
  const reap: () => void = runInNewContext(tunnel, globals)

  reap()
  globals.closeTunnelMachines = null
  reap()

  expect(trace).toEqual(['close links', 'stop endpoint', 'stop endpoint'])
  expect(first.stop).not.toHaveBeenCalled()
})
