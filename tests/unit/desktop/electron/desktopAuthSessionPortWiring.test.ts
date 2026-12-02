import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/main.ts', import.meta.url)
const source = ts.createSourceFile('main.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const declaration = source.statements.flatMap(statement =>
  ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [])
  .find(node => ts.isIdentifier(node.name) && node.name.text === 'humanAuthSessionIpc')
const call = declaration?.initializer
const ports = call && ts.isCallExpression(call) && call.arguments[0]
if (!ports || !ts.isObjectLiteralExpression(ports)) throw new Error('Missing auth session IPC port wiring')

const callbacks = ports.properties.filter(property => property.name?.getText(source) === 'set' ||
  property.name?.getText(source) === 'revoke')
if (callbacks.length !== 2) throw new Error('Missing auth session mutation ports')
const { outputText } = ts.transpileModule(`({${callbacks.map(node => node.getText(source)).join(',\n')}})`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
})

type Auth = { userId: string }
type PushedAuth = Auth | null | 'lost' | undefined

function setup() {
  const trace: unknown[] = []
  const globals = {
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
