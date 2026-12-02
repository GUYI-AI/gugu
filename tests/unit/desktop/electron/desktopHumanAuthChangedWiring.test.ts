import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const directory = new URL('../../../../apps/desktop/electron/', import.meta.url)
const entry = ts.createSourceFile('main.ts', readFileSync(new URL('main.ts', directory), 'utf8'), ts.ScriptTarget.ESNext, true)
const binding = entry.statements.find(statement => ts.isVariableStatement(statement) &&
  statement.declarationList.declarations.some(declaration => declaration.name.getText(entry) === 'onHumanAuthSessionChanged'))
const source = ts.createSourceFile('desktop-auth-session-ports.ts',
  readFileSync(new URL('desktop-auth-session-ports.ts', directory), 'utf8'), ts.ScriptTarget.ESNext, true)
const factory = source.statements.find(statement =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'createDesktopHumanAuthChangeHandler')
if (!binding || !factory) throw new Error('Missing desktop auth session wiring')
const { outputText } = ts.transpileModule([
  factory.getText(source), binding.getText(entry), ';onHumanAuthSessionChanged',
].join('\n'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })

it.each([null, undefined])('reconciles the auth change and resolves renderer account readiness for a known value (%s)', async (pushedHumanAuth) => {
  const calls: string[] = []
  const track = (name: string) => vi.fn(() => { calls.push(name) })
  const setSessionNameOwner = vi.fn(async (_owner: string) => { calls.push('session names') })
  const ownerChanged = vi.fn(async (_owner: string) => { calls.push('files') })
  const adoptCloudSessionNames = vi.fn(async () => { calls.push('adopt') })
  const refreshElectronSupabaseAuth = vi.fn(async () => { calls.push('realtime auth') })

  const onHumanAuthSessionChanged: () => void = runInNewContext(outputText, {
    exports: {},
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
