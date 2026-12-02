import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/main.ts', import.meta.url)
const source = ts.createSourceFile('main.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const statements = source.statements.map(statement => statement.getText(source))

function originalBlock(first: string, count: number, value: string) {
  const start = statements.findIndex(statement => statement.startsWith(first))
  if (start < 0) throw new Error(`Missing desktop startup block: ${first}`)
  return ts.transpileModule(statements.slice(start, start + count).join('\n') + '\n;' + value, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
}

const rosterGate = originalBlock(
  'let startSessionpageAgentRehydration!', 3, '({ startSessionpageAgentRehydration, sessionpageAgentRehydration })',
)
const rendererMetrics = originalBlock('const mainRendererResponsiveness =', 1, 'mainRendererResponsiveness')
const inheritedZone = originalBlock('const inheritedOwnerTimeZone =', 2, 'undefined')

function roster() {
  const gate: {
    startSessionpageAgentRehydration(rehydration: Promise<void>): void
    sessionpageAgentRehydration: Promise<void>
  } = runInNewContext(rosterGate)
  return gate
}

it('keeps early roster consumers waiting until the real rehydration completes', async () => {
  const gate = roster()
  const observed = vi.fn()
  void gate.sessionpageAgentRehydration.then(observed)
  const rehydration = Promise.withResolvers<void>()

  await Promise.resolve()
  expect(observed).not.toHaveBeenCalled()
  gate.startSessionpageAgentRehydration(rehydration.promise)
  await Promise.resolve()
  expect(observed).not.toHaveBeenCalled()
  rehydration.resolve()
  await gate.sessionpageAgentRehydration
  expect(observed).toHaveBeenCalledOnce()
})

it('passes the original rehydration rejection to waiting consumers', async () => {
  const gate = roster()
  const failure = new Error('rehydration fixture')
  gate.startSessionpageAgentRehydration(Promise.reject(failure))

  await expect(gate.sessionpageAgentRehydration).rejects.toBe(failure)
})

it('samples current Electron metrics, reading the first GPU only', () => {
  const gpu = { type: 'GPU', pid: 42, memory: { workingSetSize: 64 }, cpu: { percentCPUUsage: 3 } }
  const getAppMetrics = vi.fn().mockReturnValueOnce([{ type: 'Serving' }])
    .mockReturnValueOnce([{ type: 'Serving' }, gpu, { ...gpu, pid: 43 }])
  const wiring: { gpuProcess(): unknown } = runInNewContext(rendererMetrics, {
    app: { getAppMetrics }, processGoneLogger: {}, createMainRendererResponsivenessLog: (deps: object) => deps,
  })

  expect(getAppMetrics).not.toHaveBeenCalled()
  expect(wiring.gpuProcess()).toBeNull()
  expect(wiring.gpuProcess()).toEqual({ pid: 42, workingSetKb: 64, cpuPercent: 3 })
})

it.each([undefined, 'Asia/Shanghai'])('applies the inherited time zone only when provided (%s)', (zone) => {
  const ownerTimeZoneFromEnvironment = vi.fn(() => zone)
  const applyOwnerTimeZoneContext = vi.fn()

  runInNewContext(inheritedZone, { ownerTimeZoneFromEnvironment, applyOwnerTimeZoneContext })

  expect(ownerTimeZoneFromEnvironment).toHaveBeenCalledOnce()
  if (zone) expect(applyOwnerTimeZoneContext).toHaveBeenCalledExactlyOnceWith(zone)
  else expect(applyOwnerTimeZoneContext).not.toHaveBeenCalled()
})
