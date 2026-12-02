import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const directory = new URL('../../../../apps/desktop/electron/', import.meta.url)
const entry = ts.createSourceFile('main.ts', readFileSync(new URL('main.ts', directory), 'utf8'), ts.ScriptTarget.ESNext, true)
const binding = entry.statements.find(statement => ts.isVariableStatement(statement) &&
  statement.declarationList.declarations.some(declaration => declaration.name.getText(entry) === 'humanAuthSessionPorts'))
const source = ts.createSourceFile('desktop-auth-session-ports.ts',
  readFileSync(new URL('desktop-auth-session-ports.ts', directory), 'utf8'), ts.ScriptTarget.ESNext, true)
const factory = source.statements.find(statement =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'createDesktopAuthSessionPorts')
if (!binding || !factory) throw new Error('Missing desktop auth session wiring')
const { outputText } = ts.transpileModule([
  factory.getText(source), binding.getText(entry), ';humanAuthSessionPorts',
].join('\n'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })

type Auth = { userId: string }
type PushedAuth = Auth | null | 'lost' | undefined

function setup() {
  const trace: unknown[] = []
  const globals = {
    exports: {},
    pushedHumanAuth: undefined as PushedAuth,
    humanAuthRevision: 7,
    errorSummaryConsent: { identityChanged: vi.fn(() => trace.push([globals.pushedHumanAuth, globals.humanAuthRevision])) },
    projectionDeviceRuntime: { invalidate: vi.fn(() => trace.push('projection')) },
    teamPaymentCheckout: { identityChanged: vi.fn(() => trace.push('payment')) },
  }
  const wiring: { set(auth: PushedAuth): void; revoke(): void } = runInNewContext(outputText, globals)
  return { globals, wiring, trace }
}

it('writes auth, increments revision and then invalidates consent for each pushed value', () => {
  const { globals, wiring, trace } = setup()
  const auth = { userId: 'owner' }

  wiring.set(auth)
  wiring.set('lost')

  expect(globals.pushedHumanAuth).toBe('lost')
  expect(globals.humanAuthRevision).toBe(9)
  expect(trace).toEqual([[auth, 8], ['lost', 9]])
})

it('revokes projection first and forwards only a current account object to payment', () => {
  const { globals, wiring, trace } = setup()
  const auth = { userId: 'owner' }

  globals.projectionDeviceRuntime.invalidate.mockImplementationOnce(() => {
    trace.push('projection')
    globals.pushedHumanAuth = auth
    return trace.length
  })
  wiring.revoke()
  globals.pushedHumanAuth = 'lost'
  wiring.revoke()
  globals.pushedHumanAuth = undefined
  wiring.revoke()

  expect(trace).toEqual(['projection', 'payment', 'projection', 'payment', 'projection', 'payment'])
  expect(globals.teamPaymentCheckout.identityChanged.mock.calls).toEqual([[auth], [null], [null]])
})
