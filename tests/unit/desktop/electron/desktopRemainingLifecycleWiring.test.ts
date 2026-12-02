import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/main.ts', import.meta.url)
const source = ts.createSourceFile('main.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)

function compile(expression: string) {
  return ts.transpileModule(expression, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
}

function properties(variable: string) {
  const declaration = source.statements.flatMap(statement =>
    ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [])
    .find(node => ts.isIdentifier(node.name) && node.name.text === variable)
  const call = declaration?.initializer
  const ports = call && (ts.isCallExpression(call) || ts.isNewExpression(call)) && call.arguments?.[0]
  if (!ports || !ts.isObjectLiteralExpression(ports)) throw new Error(`Missing startup wiring: ${variable}`)
  return ports.properties
}

const identityCallbacks = properties('identityMigrationPause').filter(property =>
  ['pause', 'resume'].includes(property.name?.getText(source) ?? ''))
const nativeLegs = properties('killEnginesOnCrash').find(property => property.name?.getText(source) === 'legs')
const remoteTunnel = (nativeLegs?.getText(source) ?? '').match(/\['remote-tunnel', \(\) => \{[\s\S]*?\}\]/)?.[0]
if (identityCallbacks.length !== 2 || !remoteTunnel) throw new Error('Missing identity or remote tunnel lifecycle wiring')

const identity = compile(`({ ${identityCallbacks.map(node => node.getText(source)).join(',\n')} })`)
const tunnel = compile(`${remoteTunnel}[1]`)

it('pauses and resumes account migration only through the booted session lifecycle', async () => {
  const pauseForIdentityMigration = vi.fn(async () => {})
  const resumeAfterIdentityMigration = vi.fn(async () => {})
  const bootedSessionLife = vi.fn(() => ({ pauseForIdentityMigration, resumeAfterIdentityMigration }))
  const globals = { sessionLifeBooted: false, bootedSessionLife }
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
