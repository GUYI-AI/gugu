// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import ts from 'typescript'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freshLink } from '../../../support/freshLink'
import { createReactHarness } from '../../../support/testHarness'

/**
 * An account's model this computer (or this phone) answers by itself is read while the link is down (`networkMode`):
 * each one known is read here with the link down and gives its value. The last case finds a new one that says nothing.
 */
const D = '../../../../apps/desktop/src'
const here = vi.hoisted(() => {
  const answer = async () => 'here'
  const every: unknown = new Proxy(answer, { get: (_target, key) => (key === 'then' ? undefined : every) })
  return { answer, every }
})
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', async (original) => ({ ...await original<object>(), rpc: here.every, rpcOn: () => here.every,
  invokeOnMachine: async () => ({ models: [], agentDefault: { modelId: 'm1' }, sessionSelection: null }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/shell-port', async (original) => ({ ...await original<object>(), findSessionShellPort: () => ({ birthGroupJoin: async () => null }) }))
vi.mock('../../../../apps/desktop/src/components/settings/data-import/import-providers', async (original) => ({ ...await original<object>(), locateImportProvider: () => ({ scan: here.answer, listHistory: async () => ['here'] }) }))
vi.mock('../../../../apps/desktop/src/components/session-watch/sessionTimelineClient', async (original) => ({ ...await original<object>(), sessionTimelineClient: () => ({ fetchBackgroundTasks: async () => ({ runningCommandTaskIds: null }) }) }))
vi.mock('@gugu/session-chat-ui/background-rosters', async (original) => ({ ...await original<object>(), collectBackgroundCommandRoster: () => [{ taskId: 't1' }], collectSubagentRoster: () => [] }))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/nativePhoneActions', async (original) => ({ ...await original<object>(), nativePhoneActions: { deviceInfo: async () => ({ install_key: 'key', registration_id: 'phone-1' }) } }))
vi.mock('../../../../apps/desktop/src/mobile/ios-calendar/iosCalendarPermissions', async (original) => ({ ...await original<object>(), iosCalendarPermissions: { read: here.answer } }))
vi.mock('../../../../apps/desktop/src/mobile/local-agent/phoneHostRpc', async (original) => ({ ...await original<object>(), invokePhoneHost: async () => ({ conversationId: 's1', revision: 0, updatedAt: null, skills: [],
  editable: true, busy: false, limits: { maxSkills: 1, maxNameChars: 1, maxDescriptionChars: 1, maxInstructionChars: 1, maxTotalBytes: 100 } }) }))

const { followRendererSession, queryClient, readOnce } = await import('../../../../apps/desktop/src/lib/replica')
const { link } = await import('../../../../apps/desktop/src/lib/connection/link')

const me = '11111111-1111-4111-8111-111111111111'
beforeEach(() => { freshLink(); followRendererSession('SIGNED_IN', me); link.os(false); expect(link.state()).toBe('down') })
afterEach(() => { queryClient.clear(); freshLink() })

/** A model only its hook reads: what it holds once a surface using that hook is drawn. */
async function drawn(name: string, use: () => unknown): Promise<unknown> {
  const harness = createReactHarness()
  function Surface() { use(); return null }
  await harness.render(createElement(Surface))
  try {
    return await vi.waitFor(() => {
      const query = queryClient.getQueryCache().find({ queryKey: [name, me], exact: false })
      if (query?.state.status !== 'success') throw new Error(`${name}: ${query?.state.status ?? 'not asked'} ${query?.state.fetchStatus ?? ''}`)
      return { read: query.state.data }
    })
  } finally { harness.cleanup() }
}

const noTurns: never[] = []
const ofThisComputer: Record<string, () => Promise<unknown>> = {
  'an attachment thumbnail': async () => {
    const { lendSessionFileReader } = await import(`${D}/lib/session/sessionFileReaders`)
    lendSessionFileReader('s1', { whole: async () => new Blob(['here']), chunk: async () => ({ size: 4, etag: '1', data: btoa('here') }) })
    const { sessionThumb } = await import(`${D}/lib/files/attachmentBytes`)
    return sessionThumb({ kind: 'session-file', sessionId: 's1', path: '/a.png', sha256: null } as never)
  },
  permissionMenu: async () => {
    const { usePermissionMenu } = await import(`${D}/session/renderer/features/sessions/session-config/use-permission-menu`)
    return drawn('permissionMenu', () => usePermissionMenu({ provider: 'codex', model: null, machine: null, leg: 'acp' }))
  },
  settingsImportSourceCounts: async () => (await import(`${D}/components/settings/data-import/import-replicas`)).importSourceCounts.fetch('cursor', null),
  settingsImportedSourceHistory: async () => (await import(`${D}/components/settings/data-import/import-replicas`)).importedSourceHistory.fetch('cursor'),
  sessionBackgroundTasks: async () => {
    const { usePhoneBackgroundTasks } = await import(`${D}/components/session-watch/background-tasks`)
    return drawn('sessionBackgroundTasks', () => usePhoneBackgroundTasks('d1', 's1', noTurns, 0, true, noTurns, true))
  },
  sessionPlatformSelection: async () => (await import(`${D}/session/renderer/features/sessions/session-config/platform-model-catalog`)).sessionPlatformSelection.fetch('s1', 'codex', 'acp' as never, null),
  'managed-agent-versions': async () => (await import(`${D}/session/renderer/features/settings/agents-page/managed-versions-model`)).managedVersions.fetch(null, 'codex'),
  'session-birth-group-join': async () => {
    const { useBirthGroupJoin } = await import(`${D}/session/renderer/features/sessions/acp/use-birth-group-join`)
    return drawn('session-birth-group-join', () => useBirthGroupJoin('s1'))
  },
  phoneInstallation: async () => (await import(`${D}/mobile/phone-device/phoneInstallation`)).phoneInstallation.fetch(),
  iosCalendarConnection: async () => (await import(`${D}/mobile/ios-calendar/iosCalendarConnection`)).iosCalendarConnection.fetch(),
  phoneTaskSkills: async () => {
    const { phoneInstallId, thisPhoneDeviceId } = await import(`${D}/mobile/phone-device/phoneDeviceSettings`)
    phoneInstallId('key', 'phone-1')
    return (await import(`${D}/mobile/local-agent/phoneSessionSkills`)).phoneSessionSkills.fetch(thisPhoneDeviceId(me)!, 's1')
  },
  'a one-off read (readOnce)': () => readOnce(here.answer),
}

it.each(Object.entries(ofThisComputer))('the link is down: %s is still read', async (_name, read) => {
  // A read that waits for the link is held as paused: that is asked, not how long it took (the first read of a file also loads its module).
  let stop = (): void => undefined
  const waits = new Promise((resolve) => {
    stop = queryClient.getQueryCache().subscribe(({ query }) => { if (query.state.fetchStatus === 'paused') resolve('it waits for the link') })
  })
  try { expect(await Promise.race([read(), waits])).not.toBe('it waits for the link') } finally { stop() }
}, 20_000)

/** `replica({…})` of an account whose own text asks this computer (its main process) and which does not say `networkMode`. */
function silent(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit)
    if (!ts.isCallExpression(node) || node.expression.getText() !== 'replica' || !node.arguments[0] || !ts.isObjectLiteralExpression(node.arguments[0])) return
    const text = node.arguments[0].getText()
    if (/scope: 'account'/.test(text) && !/networkMode|\.\.\.ofMachine/.test(text) && /(?<![\w.])rpc\.|desktopIpc\(|\.invoke\(/.test(text)) found.push(`${path}: ${/name: '([^']+)'/.exec(text)?.[1]}`)
  }
  visit(source)
  return found
}

it('a model of the account that asks this computer says when it may be read (networkMode)', () => {
  const root = join(__dirname, '../../../../apps/desktop/src')
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  const defining = files.map(file => join(root, file)).filter(path => readFileSync(path, 'utf8').includes('replica('))
  expect(defining.length).toBeGreaterThan(100)
  expect(defining.flatMap(silent)).toEqual([])
})
