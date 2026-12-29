// @vitest-environment jsdom
// The switcher's rows for spaces an account kept here can enter (PageSpace.reach): one row a space, this device's own
// sign-in first; and the entry uses that account without switching to it.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ListedPageSignIn } from '../../../../apps/desktop/shared/account-process-mode'

const test = vi.hoisted(() => ({
  listed: [] as unknown[], enterSpace: undefined as undefined | ((key: string, token: string) => Promise<unknown>),
  enterThrough: vi.fn(async () => 'switched'), switchAccount: vi.fn(async () => 'switched'),
}))
vi.mock('@gugu/edition/renderer', () => ({ edition: { me: { get enterSpace() { return test.enterSpace } } } }))
vi.mock('@/platform', () => ({ platform: { listPageSignIns: async () => test.listed, openPageSignIn: async () => null } }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: () => {} }) }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { enterThrough: test.enterThrough, switchAccount: test.switchAccount } }))

import { spaces } from '../../../../apps/desktop/src/features/accounts/spaces'

const reach = [{ accountId: 'lab', name: 'Lab', key: 'team-lab' }, { accountId: 'studio', name: 'Studio', key: 'team-studio' }]
const me: ListedPageSignIn = { accountId: 'me', email: 'me@example.test', space: { kind: 'personal', name: null, reach }, signedOut: false }
const studio: ListedPageSignIn = { accountId: 'studio', email: 'seat@team.invalid', space: { kind: 'organization', name: 'Studio' }, signedOut: false }
beforeEach(() => { vi.clearAllMocks(); test.enterSpace = async () => ({}); test.listed = [me, studio] })

it('lists a space this device holds no sign-in for beside the ones it does, once each', async () => {
  await spaces.refresh()
  expect(spaces.getSnapshot().map(space => [space.accountId, space.kind, space.name, space.through?.key ?? null])).toEqual([
    ['me', 'personal', null, null], ['lab', 'organization', 'Lab', 'team-lab'], ['studio', 'organization', 'Studio', null],
  ])
  // A space only reachable says no address: the one of the account that enters it is not its own.
  expect(spaces.getSnapshot()[1].email).toBeNull()
  await spaces.switchTo('studio')
  expect(test.switchAccount).toHaveBeenCalledExactlyOnceWith('studio')
  await spaces.switchTo('lab')
  expect(test.enterThrough).toHaveBeenCalledExactlyOnceWith('me', expect.any(Function))
})

it('enters a signed-out space through the account that reaches it, instead of asking the person again', async () => {
  test.listed = [me, { ...studio, signedOut: true }]
  await spaces.refresh()
  expect(spaces.getSnapshot().find(space => space.accountId === 'studio')).toMatchObject({ signedOut: false, through: { accountId: 'me', key: 'team-studio' } })
})

it('keeps a disabled row disabled, with the address it is known by, until an account kept here reaches it again', async () => {
  const gone: ListedPageSignIn = { ...studio, signedOut: true, disabled: true, space: { kind: 'organization', name: 'Studio', address: 'me@studio.test' } }
  test.listed = [gone]
  await spaces.refresh()
  expect(spaces.getSnapshot()).toMatchObject([{ email: 'me@studio.test', address: 'me@studio.test', signedOut: true, disabled: true }])
  test.listed = [me, gone]
  await spaces.refresh()
  const row = spaces.getSnapshot().find(space => space.accountId === 'studio')!
  expect([row.signedOut, row.disabled, row.through?.key]).toEqual([false, undefined, 'team-studio'])
})

it('enters through that account on the same tap when the sign-in of its own turns out to be over', async () => {
  await spaces.refresh()
  test.switchAccount.mockImplementationOnce(async () => { test.listed = [me, { ...studio, signedOut: true }]; return 'needs-sign-in' })
  await expect(spaces.switchTo('studio')).resolves.toBe('switched')
  expect(test.enterThrough).toHaveBeenCalledExactlyOnceWith('me', expect.any(Function))
})

it('reaches nothing through an account that is signed out itself, or in an edition that enters no space', async () => {
  test.listed = [{ ...me, signedOut: true }, studio]
  await spaces.refresh()
  expect(spaces.getSnapshot().map(space => space.accountId)).toEqual(['me', 'studio'])
  test.listed = [me]; test.enterSpace = undefined
  await spaces.refresh()
  expect(spaces.getSnapshot().map(space => space.accountId)).toEqual(['me'])
})

// @@@one-renewer - borrowing a kept sign-in is the app's own account rows' alone: no agent tool, App bridge or plugin
// reaches it. A new caller is a decision to make here.
it('keeps the borrow of a kept sign-in to the account switcher', () => {
  const root = path.resolve(__dirname, '../../../..')
  const files = (directory: string): string[] => readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const file = `${directory}/${entry.name}`
    if (entry.isDirectory()) return ['node_modules', 'tests', 'dist'].includes(entry.name) ? [] : files(file)
    return /\.(ts|tsx|mjs|cjs|js)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [file] : []
  })
  const sources = ['apps/desktop/src', 'apps/desktop/electron', 'apps/desktop/shared', 'packages'].flatMap(files)
  const using = (pattern: RegExp) => sources.filter(file => pattern.test(readFileSync(path.join(root, file), 'utf8'))).sort()
  expect(using(/\.enterThrough\(/)).toEqual(['apps/desktop/src/features/accounts/spaces.ts'])
  expect(using(/page-sign-ins:(open|renewed)/)).toEqual(['apps/desktop/electron/account-session-ipc.ts', 'apps/desktop/electron/preload.ts'])
  expect(using(/\b(openPageSignIn|renewPageSignIn)\b/)).toEqual([
    'apps/desktop/electron/preload.ts', 'apps/desktop/src/env.d.ts', 'apps/desktop/src/features/accounts/spaces.ts',
    'apps/desktop/src/lib/sessionCoordinator.ts', 'apps/desktop/src/platform/electron.ts',
    'apps/desktop/src/platform/mobileRuntimeRegistry.ts', 'apps/desktop/src/platform/types.ts',
  ])
})

it('keeps the picture with the sign-in and does not use it for a different reachable space', async () => {
  const avatarUrl = 'https://example.test/me.png', logo = 'data:image/png;base64,AA=='
  test.listed = [
    { ...me, space: { ...me.space!, avatarUrl } },
    { ...studio, space: { ...studio.space!, logo } },
  ]
  await spaces.refresh()
  const [personal, lab, kept] = spaces.getSnapshot()
  expect(personal.avatarUrl).toBe(avatarUrl)
  expect(lab.logo).toBeUndefined()
  expect(lab.avatarUrl).toBeUndefined()
  expect(kept.logo).toBe(logo)
  expect(kept.avatarUrl).toBeUndefined()
})
