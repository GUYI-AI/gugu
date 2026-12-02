import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/main.ts', import.meta.url)
const source = ts.createSourceFile('main.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const changed = source.statements.find(statement =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'onHumanAuthSessionChanged')
if (!changed) throw new Error('Missing human account change handler')
const { outputText } = ts.transpileModule(changed.getText(source) + '\n;onHumanAuthSessionChanged', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
})

it.each([null, undefined])('reconciles the auth change and resolves renderer account readiness for a known value (%s)', async (pushedHumanAuth) => {
  const calls: string[] = []
  const track = (name: string) => vi.fn(() => { calls.push(name) })
  const setSessionNameOwner = vi.fn(async (_owner: string) => { calls.push('session names') })
  const ownerChanged = vi.fn(async (_owner: string) => { calls.push('files') })
  const adoptCloudSessionNames = vi.fn(async () => { calls.push('adopt') })
  const refreshElectronSupabaseAuth = vi.fn(async () => { calls.push('realtime auth') })

  const onHumanAuthSessionChanged: () => void = runInNewContext(outputText, {
    pushedHumanAuth,
    rendererAccountKnown: { resolve: track('renderer ready') },
    resumeAccountClosureV2: track('closure'),
    questionCardSync: { wake: track('questions') },
    externalImport: { ownerChanged: track('import') },
    resumeDeclaredUploads: track('uploads'),
    projectionDeviceRuntime: { invalidate: track('projection') },
    emdashBridgeModule: { setSessionNameOwner },
    accountId: () => 'owner',
    adoptCloudSessionNames,
    nativeFiles: { ownerChanged },
    refreshElectronSupabaseAuth,
    deviceRuntimeHost: { notifyAuthChanged: track('device runtime') },
    tunnelMachines: { accountChanged: track('tunnels') },
    deviceProjectsPublisher: { notify: track('device projects') },
    localDeviceId: track('local device'),
    handOffWechatIfAny: track('wechat'),
    refreshPlatformCredentials: track('credentials'),
  })

  onHumanAuthSessionChanged()
  expect(calls).toEqual([
    ...(pushedHumanAuth === undefined ? [] : ['renderer ready']),
    'closure', 'questions', 'import', 'uploads', 'projection', 'session names',
    'files', 'realtime auth', 'device runtime', 'tunnels', 'device projects',
    'local device', 'wechat', 'credentials',
  ])
  expect(setSessionNameOwner).toHaveBeenCalledExactlyOnceWith('owner')
  expect(ownerChanged).toHaveBeenCalledExactlyOnceWith('owner')
  await vi.waitFor(() => expect(adoptCloudSessionNames).toHaveBeenCalledOnce())
  expect(calls.at(-1)).toBe('adopt')
})
