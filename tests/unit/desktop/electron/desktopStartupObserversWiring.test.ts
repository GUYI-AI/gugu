import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/desktop-startup-observers.ts', import.meta.url)
const source = ts.createSourceFile('desktop-startup-observers.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)

function stageCall(name: string) {
  const declaration = source.statements.find(statement =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === name)
  if (!declaration) throw new Error(`Missing startup observer: ${name}`)
  return ts.transpileModule(`${declaration.getText(source)}
;${name}()`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}

const rosterGate = stageCall('createSessionpageAgentRehydrationGate')
const rendererMetrics = stageCall('readDesktopGpuProcess')
const inheritedZone = stageCall('applyInheritedDesktopOwnerTimeZone')

function roster() {
  const gate: {
    startSessionpageAgentRehydration(rehydration: Promise<void>): void
    sessionpageAgentRehydration: Promise<void>
  } = runInNewContext(rosterGate, { exports: {} })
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
  const sample = () => runInNewContext(rendererMetrics, { exports: {}, app: { getAppMetrics } })

  expect(getAppMetrics).not.toHaveBeenCalled()
  expect(sample()).toBeNull()
  expect(sample()).toEqual({ pid: 42, workingSetKb: 64, cpuPercent: 3 })
})

it.each([undefined, 'Asia/Shanghai'])('applies the inherited time zone only when provided (%s)', (zone) => {
  const ownerTimeZoneFromEnvironment = vi.fn(() => zone)
  const applyOwnerTimeZoneContext = vi.fn()

  runInNewContext(inheritedZone, { exports: {}, ownerTimeZoneFromEnvironment, applyOwnerTimeZoneContext })

  expect(ownerTimeZoneFromEnvironment).toHaveBeenCalledOnce()
  if (zone) expect(applyOwnerTimeZoneContext).toHaveBeenCalledExactlyOnceWith(zone)
  else expect(applyOwnerTimeZoneContext).not.toHaveBeenCalled()
})
