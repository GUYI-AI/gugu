import { mkdtemp, mkdir, rm, writeFile, unlink, symlink, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
const profile = vi.hoisted(() => ({ unavailable: false, warn: vi.fn() }))

vi.mock('../../../../apps/desktop/electron/lib/logger', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../../apps/desktop/electron/lib/logger')>()
  return { ...real, createLogger: (scope: string) => {
    const logger = real.createLogger(scope)
    return scope === 'sessionpage/local-sessions' ? { ...logger, warn: profile.warn } : logger
  } }
})

// Codex's default root hangs off the account's profile folder on Windows (`harnessOsHome`, via `os.userInfo()`): keep it
// on a fixture folder so no run lists the real user's ~/.codex.
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>()
  const userInfo = (() => {
    if (profile.unavailable) throw new Error('synthetic delayed profile failure')
    return { uid: 1, gid: 1, username: 'fixture', shell: null, homedir: join(os.tmpdir(), 'gugu-test-no-profile') }
  }) as unknown as typeof os.userInfo
  return { ...os, default: { ...os, userInfo }, userInfo }
})
import { createHostLocalSessionSource, transcriptScanOptions, type HostLocalSessionSource } from '../../../../apps/desktop/electron/sessionpage/local-session-source'

import { nativeDefaultRoot } from '@gugu/session-core/agents/plugins/helpers'
import { reportAgentHomeMigrationFailure } from '../../../../apps/desktop/electron/foundation/error-summary-reporting-host'

const roots: string[] = []
const sources: HostLocalSessionSource[] = []
afterEach(async () => {
  await Promise.all(sources.splice(0).map((source) => source.dispose()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('keeps the explicit and managed roots when Windows Profile resolution throws', async () => {
  const root = await mkdtemp(join(tmpdir(), 'app-sessions-no-profile-'))
  roots.push(root)
  const native = join(root, 'native')
  const gugu = join(root, 'gugu')
  const env = { GUGU_HOME: gugu, CODEX_HOME: native }
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  profile.unavailable = true
  let options: ReturnType<typeof transcriptScanOptions>
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    options = transcriptScanOptions(env, join(root, 'home'))
  } finally {
    Object.defineProperty(process, 'platform', platform)
    profile.unavailable = false
  }
  expect(options.nativeHomes.codex).toEqual([native])
  expect(options.managedHomes?.codex).toEqual([join(gugu, 'agent-homes', 'codex', '.codex')])
  expect(options.nativeHomes?.['claude-code']).toEqual([join(root, 'home', '.claude')])
})

it('reports one profile outage across distinct startup checks, then reports a later outage after recovery', () => {
  const event = Symbol.for('gugu.error-summary.agent-home-migration')
  const report = vi.fn()
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const root = join(tmpdir(), 'profile-episode-fixture')
  const explicit = join(root, 'explicit')
  const env = { GUGU_HOME: join(root, 'gugu'), CODEX_HOME: explicit }
  const profileSpec = { userPath: '.codex', osHome: 'profile' as const }
  const check = (area: Parameters<typeof reportAgentHomeMigrationFailure>[1]) => {
    try { nativeDefaultRoot(profileSpec, root) }
    catch (error) { reportAgentHomeMigrationFailure(error, area) }
  }
  profile.warn.mockClear()
  process.on(event, report)
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    nativeDefaultRoot(profileSpec, root)
    profile.unavailable = true
    expect(transcriptScanOptions(env, root).nativeHomes.codex).toEqual([explicit])
    check('inventory')
    check('native-history')
    const options = transcriptScanOptions(env, root)
    expect(options.nativeHomes.codex).toEqual([explicit])
    expect(options.managedHomes?.codex).toEqual([join(env.GUGU_HOME, 'agent-homes', 'codex', '.codex')])
    expect(options.nativeHomes['claude-code']).toEqual([join(root, '.claude')])
    expect(report.mock.calls.map(([, area]) => area)).toEqual(['inventory'])
    expect(profile.warn).toHaveBeenCalledTimes(1)

    profile.unavailable = false
    expect(transcriptScanOptions(env, root).nativeHomes.codex).toHaveLength(2)
    profile.unavailable = true
    check('native-history')
    check('inventory')
    transcriptScanOptions(env, root)
    expect(report.mock.calls.map(([, area]) => area)).toEqual(['inventory', 'native-history'])
    expect(profile.warn).toHaveBeenCalledTimes(2)
    // Same ordinary error object and message must not be mistaken for an OS profile outage.
    const other = new Error('Could not resolve the Windows account profile')
    reportAgentHomeMigrationFailure(other, 'inventory')
    reportAgentHomeMigrationFailure(other, 'native-history')
    expect(report).toHaveBeenCalledTimes(4)
  } finally {
    profile.unavailable = false
    nativeDefaultRoot(profileSpec, root)
    Object.defineProperty(process, 'platform', platform)
    process.off(event, report)
  }
})

it('reads only an indexed source/path, pages turns, and retains the realpath boundary after indexing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'app-sessions-'))
  roots.push(root)
  const native = join(root, 'native')
  await mkdir(join(native, 'projects'), { recursive: true })
  const filePath = join(native, 'projects', 'main.jsonl')
  await writeFile(filePath, [
    { type: 'user', sessionId: 'main', cwd: '/project', message: { role: 'user', content: 'hello' } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } },
  ].map((entry) => JSON.stringify(entry)).join('\n'))
  const source = createHostLocalSessionSource(root, { nativeHomes: { 'claude-code': [native], codex: [native] } })
  sources.push(source)
  const read = { filePath, source: 'claude-code' as const }
  await expect(source.read(read)).rejects.toMatchObject({ code: 'not-found' })
  const index = await source.list({ cwd: '/project', limit: 1 })
  expect(index.rows.map((row) => row.filePath)).toEqual([filePath])
  expect((await source.list({ cwd: '/other' })).rows).toEqual([])
  expect((await source.list({ cwd: '/project', offset: 1 })).rows).toEqual([])
  const page = await source.read({ ...read, limit: 1 })
  expect(page).toMatchObject({ total: 2, nextOffset: 1, turns: [{ content: 'hello' }] })
  expect(await source.read({ ...read, limit: 1, offset: 1 })).toMatchObject({ total: 2, nextOffset: null, turns: [{ content: 'answer' }] })
  await expect(source.read({ ...read, source: 'codex' })).rejects.toMatchObject({ code: 'not-found' })
  const outside = join(root, 'outside.jsonl')
  await writeFile(outside, 'private outside content')
  await unlink(filePath)
  await symlink(outside, filePath)
  await expect(source.read(read)).rejects.toThrow(/transcript-outside-roots/)
})

it('lists what Gugu runs on a computer where only Gugu has run agents, and nothing else of its managed homes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'app-sessions-managed-'))
  roots.push(root)
  const home = join(root, 'home')
  const managed = join(root, 'gugu', 'agent-homes')
  const source = createHostLocalSessionSource(root, transcriptScanOptions({ GUGU_HOME: join(root, 'gugu') }, home))
  sources.push(source)
  const claude = (configDir: string, id: string) => join(configDir, 'projects', 'work', `${id}.jsonl`)
  const record = async (path: string, id: string, writtenAt: number) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({ type: 'user', sessionId: id, cwd: '/work', message: { role: 'user', content: `ask ${id}` } }))
    await utimes(path, writtenAt, writtenAt)
  }
  const mine = claude(join(managed, 'claude', '.claude'), 'mine')
  await record(mine, 'mine', 1_000)
  // Also in the managed home, and not this Gugu's to show: another account's task.
  const other = claude(join(managed, 'claude', '.claude'), 'other')
  await record(other, 'other', 2_000)
  const codex = join(managed, 'codex', '.codex', 'sessions', '2026', '12', '11', 'rollout-2026-12-11T00-00-00-mine-codex.jsonl')
  await mkdir(dirname(codex), { recursive: true })
  await writeFile(codex, [
    { type: 'session_meta', payload: { id: 'mine-codex', cwd: '/work' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ask codex' }] } },
  ].map((entry) => JSON.stringify(entry)).join('\n'))

  // The person's own list (agent history, import) stays the person's own.
  const own = await source.list({})
  expect(own).toMatchObject({ rows: [], matched: 0, discovered: 0, pending: 0 })
  expect((await source.list({ mode: 'cached' })).rows).toEqual([])

  const gugu = new Map([['mine', null], ['mine-codex', null]])
  const index = await source.list({ managed: gugu })
  expect(index.rows.map((row) => row.filePath).sort()).toEqual([mine, codex].sort())
  expect(index).toMatchObject({ matched: 2, pending: 0 })
  expect((await source.list({})).rows).toEqual([])

  expect(await source.read({ filePath: mine, source: 'claude-code', managed: gugu })).toMatchObject({ turns: [{ content: 'ask mine' }] })
  await expect(source.read({ filePath: other, source: 'claude-code', managed: gugu })).rejects.toMatchObject({ code: 'not-found' })
  await expect(source.read({ filePath: mine, source: 'claude-code' })).rejects.toMatchObject({ code: 'not-found' })
})

it('lists a session carried into the managed home once, as it was written last', async () => {
  const root = await mkdtemp(join(tmpdir(), 'app-sessions-carried-'))
  roots.push(root)
  const home = join(root, 'home')
  const source = createHostLocalSessionSource(root, transcriptScanOptions({ GUGU_HOME: join(root, 'gugu') }, home))
  sources.push(source)
  const original = join(home, '.claude', 'projects', 'work', 'carried.jsonl')
  const carried = join(root, 'gugu', 'agent-homes', 'claude', '.claude', 'projects', 'work', 'carried.jsonl')
  for (const [path, writtenAt] of [[original, 1_000], [carried, 2_000]] as const) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({ type: 'user', sessionId: 'carried', cwd: '/work', message: { role: 'user', content: 'hello' } }))
    await utimes(path, writtenAt, writtenAt)
  }
  expect((await source.list({ managed: new Map([['carried', null]]) })).rows.map((row) => row.filePath)).toEqual([carried])
  expect((await source.list({ managed: new Map() })).rows.map((row) => row.filePath)).toEqual([original])
  expect((await source.list({})).rows.map((row) => row.filePath)).toEqual([original])
})

it('lists the record file a wrapped engine reported, and nothing else of the folder the wrapper keeps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'app-sessions-wrapped-'))
  roots.push(root)
  const home = join(root, 'home')
  const options = transcriptScanOptions({ GUGU_HOME: join(root, 'gugu') }, home)
  const open = () => {
    const source = createHostLocalSessionSource(root, options)
    sources.push(source)
    return source
  }
  const folder = join(home, '.wrapper', 'accounts', 'one', 'projects', 'work')
  const record = async (id: string) => {
    const path = join(folder, `${id}.jsonl`)
    await mkdir(folder, { recursive: true })
    await writeFile(path, JSON.stringify({ type: 'user', sessionId: id, cwd: '/work', message: { role: 'user', content: `ask ${id}` } }))
    return path
  }
  const mine = await record('mine')
  const neighbour = await record('neighbour')
  const managed = new Map([
    ['mine', { source: 'claude-code' as const, path: mine }],
    ['gone', { source: 'claude-code' as const, path: join(folder, 'gone.jsonl') }],
    ['unreported', null],
  ])
  const paths = async (source: HostLocalSessionSource, params: Parameters<HostLocalSessionSource['list']>[0]) =>
    (await source.list(params)).rows.map((row) => row.filePath)

  const source = open()
  expect(await source.list({ managed })).toMatchObject({ rows: [{ filePath: mine }], matched: 1, pending: 0 })
  expect(await source.read({ filePath: mine, source: 'claude-code', managed })).toMatchObject({ turns: [{ content: 'ask mine' }] })
  await expect(source.read({ filePath: neighbour, source: 'claude-code', managed })).rejects.toMatchObject({ code: 'not-found' })
  // The person's own list never learns of it, in this run or from the saved index of the next.
  expect(await paths(source, {})).toEqual([])
  await source.dispose()
  const next = open()
  expect(await paths(next, { mode: 'cached' })).toEqual([])
  expect(await paths(next, { mode: 'cached', managed })).toEqual([mine])

  await unlink(mine)
  expect(await next.list({ managed })).toMatchObject({ rows: [], matched: 0, pending: 0 })
})
