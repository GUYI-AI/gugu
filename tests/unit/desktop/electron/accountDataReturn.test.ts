import { createCipheriv, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SafeStorage } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Bringing back what an account's own process kept apart (account-data-return.ts @@@account-data-return).
const cut = vi.hoisted(() => ({ at: '' }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, rename: (from: string, to: string) => cut.at && to.endsWith(cut.at) ? Promise.reject(new Error('killed')) : fs.rename(from, to) }
})
const { returnAccountData } = await import('../../../../apps/desktop/electron/sessionpage/account-data-return')
const { holdDirectory, releaseHeldDirectories, AccountInstanceLock } = await import('../../../../apps/desktop/electron/server/server-account-instance-lock')

const A = '2d123626-8215-4fa5-93ee-30b05b666453', B = '8967eb6a-0000-4000-8000-000000000000'
const OLD = 1_798_000_000, MID = OLD + 100, NEW = OLD + 200
let root: string, userData: string, home: string
const inA = (...parts: string[]) => path.join(userData, 'accounts', A, ...parts), inB = (...parts: string[]) => path.join(userData, 'accounts', B, ...parts)
const read = (file: string) => readFileSync(file, 'utf8')
function write(file: string, value: unknown, time: number) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  utimesSync(file, time, time)
}
const agent = (id: string, owner?: string, model = 'old') => ({ name: id, model, gugu_user_id: id, cache: owner ? { sessionpage_owner_user_id: owner } : {} })
const roster = () => Object.fromEntries((JSON.parse(read(path.join(home, 'agents.json'))) as { agents: ReturnType<typeof agent>[] }).agents.map(row => [row.gugu_user_id, row.model]))
const marked = (at: (...parts: string[]) => string) => existsSync(at('home', '.machine-home-carried'))

/** The system's protection, as this test can look into it. */
const system = (usable = true): SafeStorage => ({
  isEncryptionAvailable: () => usable, getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: (text: string) => Buffer.from(`system:${text}`),
  decryptString: (sealed: Buffer) => { if (!sealed.toString().startsWith('system:')) throw new Error('cannot decrypt'); return sealed.toString().slice(7) },
}) as unknown as SafeStorage
const run = (storage = system()) => returnAccountData({ userData, home, storage })

function secrets(at: (...parts: string[]) => string, rows: Record<string, string | Buffer>) {
  const key = randomBytes(32)
  writeFileSync(at('task-host-secret.key'), key)
  const db = new DatabaseSync(at('gugu4.db'))
  db.exec('CREATE TABLE app_secrets (key TEXT PRIMARY KEY, secret TEXT NOT NULL); CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE provider_accounts (provider_id TEXT, credential_ref TEXT, meta TEXT)')
  for (const [name, value] of Object.entries(rows)) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = typeof value === 'string' ? Buffer.concat([cipher.update(value), cipher.final()]) : value
    db.prepare('INSERT INTO app_secrets VALUES (?, ?)').run(name, (typeof value === 'string' ? Buffer.concat([iv, cipher.getAuthTag(), body]) : body).toString('base64'))
    db.prepare('INSERT INTO provider_accounts VALUES (?, ?, ?)').run(`harness:${name}`, name, name === 'named' ? '{"displayName":"Our gateway"}' : null)
  }
  db.prepare('INSERT INTO kv VALUES (?, ?)').run('skill-library:enabled', JSON.stringify({ [at('home', 'skill-library', 'imported', 'notes')]: false }))
  db.close()
}
function saved(at: (...parts: string[]) => string) {
  const db = new DatabaseSync(at('gugu4.db'))
  try {
    return { kv: (db.prepare('SELECT value FROM kv').get() as { value: string }).value, secrets: Object.fromEntries((db.prepare('SELECT key, secret FROM app_secrets').all() as { key: string; secret: string }[]).map(row => [row.key, Buffer.from(row.secret, 'base64').toString()])) }
  } finally { db.close() }
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'account-return-'))
  userData = path.join(root, 'userData'); home = path.join(root, '.gugu')
  vi.stubEnv('GUGU_TMUX_BIN', process.platform === 'win32' ? 'cmd' : 'true')
  // Before the accounts had processes.
  write(path.join(home, 'agents.json'), { agents: [agent('a1', A), agent('a-deleted-since', A), agent('b1', B)] }, OLD)
  write(path.join(home, 'runtime-sessions', 'a1.json'), 'old sign-in', OLD)
  write(path.join(home, 'auth.json'), { user_id: B, email: null, access_token: 'x.y.z', refresh_token: 'r', refresh_owner: 'desktop', updated_at: 'now' }, OLD)
  write(path.join(userData, 'apps', 'notes', 'app.js'), 'notes 1', OLD)
  write(path.join(userData, 'apps', '.dock.json'), ['notes'], OLD)
  write(path.join(userData, 'apps', '.granted-permissions.json'), { notes: 'old', only: 'window' }, OLD)
  write(path.join(userData, 'extension-data', 'notes', 'n.json'), 'before', OLD)
  for (const at of [inA, inB]) write(at('home', '.machine-home-carried'), 'now', MID)
  // What each account's process kept.
  write(inA('home', 'agents.json'), { agents: [agent('a1', A, 'new'), agent('a2', A)] }, MID)
  write(inB('home', 'agents.json'), { agents: [agent('b1', B, 'new')] }, NEW)
  write(inA('home', 'runtime-sessions', 'a1.json'), 'new sign-in', MID)
  write(inA('home', 'auth.json'), 'not the window\'s', NEW)
  write(inA('home', 'private', 'password-vault', 'v1', A), 'carried copy', NEW)
  write(inA('home', 'file-store', 'blob'), 'cache', NEW)
  write(inA('apps', 'notes', 'app.js'), 'notes 2', MID)
  write(inB('apps', 'notes', 'app.js'), 'notes 3', NEW)
  write(inA('apps', 'board', 'app.js'), 'board', MID)
  write(inA('apps', '.dock.json'), ['board'], MID)
  write(inB('apps', '.dock.json'), ['notes', 'board'], NEW)
  write(inA('apps', '.granted-permissions.json'), { notes: 'mid', board: 'a' }, MID)
  write(inB('apps', '.granted-permissions.json'), { notes: 'new' }, NEW)
  write(inA('extension-data', 'notes', 'n.json'), 'A wrote', NEW)
  write(inB('extension-data', 'notes', 'n.json'), 'B wrote', MID)
  write(inB('extension-data', 'notes', 'only-b.json'), 'B wrote', MID)
  write(inA('harness-connections', 'codex', 'c1', '.codex', 'auth.json'), 'codex', MID)
  write(inB('harness-connections', 'codex', 'c2', '.codex', 'auth.json'), 'codex', MID)
  write(inA('session-journal', 's1.jsonl'), 'journal', MID)
})
afterEach(() => { releaseHeldDirectories(); cut.at = ''; vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

function returned() {
  expect(roster()).toEqual({ a1: 'new', a2: 'old', b1: 'new' })
  expect(read(path.join(home, 'runtime-sessions', 'a1.json'))).toBe('new sign-in')
  expect(read(path.join(userData, 'apps', 'notes', 'app.js'))).toBe('notes 3')
  expect(read(path.join(userData, 'apps', 'board', 'app.js'))).toBe('board')
  expect(JSON.parse(read(path.join(userData, 'apps', '.dock.json')))).toEqual(['notes', 'board'])
  expect(JSON.parse(read(path.join(userData, 'apps', '.granted-permissions.json')))).toEqual({ notes: 'new', board: 'a', only: 'window' })
  expect(readdirSync(path.join(userData, 'extension-data', 'notes'))).toEqual(['n.json'])
  expect(read(path.join(userData, 'extension-data', 'notes', 'n.json'))).toBe('A wrote')
  expect(readdirSync(path.join(userData, 'harness-connections', 'codex')).sort()).toEqual(['c1', 'c2'])
  expect([marked(inA), marked(inB)]).toEqual([false, false])
}

describe('bringing the accounts\' data back to the window', () => {
  it('takes the newer of every thing, for all accounts, and leaves the computer\'s own', async () => {
    expect(await run()).toMatchObject({ accounts: 2, lostKeys: [] })
    returned()
    expect(JSON.parse(read(path.join(home, 'device-runtime-owner.json')))).toEqual({ owner_user_id: B })
    expect((JSON.parse(read(path.join(home, 'auth.json'))) as { user_id: string }).user_id).toBe(B)
    for (const left of ['private', 'file-store']) expect(existsSync(path.join(home, left))).toBe(false)
    expect(existsSync(path.join(userData, 'session-journal'))).toBe(false)
  })

  it('keeps what it replaced, and the accounts\' own copies', async () => {
    await run()
    expect(read(path.join(home, 'replaced-by-account-data', 'runtime-sessions', 'a1.json'))).toBe('old sign-in')
    expect(read(inA('apps', 'notes', 'app.js'))).toBe('notes 2')
    expect(read(inB('extension-data', 'notes', 'n.json'))).toBe('B wrote')
  })

  it('leaves what the window wrote later', async () => {
    write(path.join(home, 'runtime-sessions', 'a1.json'), 'latest', NEW + 100)
    write(path.join(home, 'agents.json'), { agents: [agent('a1', A, 'latest')] }, NEW + 100)
    await run()
    expect(read(path.join(home, 'runtime-sessions', 'a1.json'))).toBe('latest')
    expect(roster()).toEqual({ a1: 'latest', a2: 'old', b1: 'new' })
  })

  it('runs once, and only for an account that had its own process', async () => {
    await run()
    write(inA('home', 'runtime-sessions', 'a1.json'), 'after', NEW + 100)
    expect(await run()).toBeNull()
    expect(read(path.join(home, 'runtime-sessions', 'a1.json'))).toBe('new sign-in')
  })

  it.each(['agents.json', 'a1.json', path.join('apps', 'notes'), '.dock.json', path.join('extension-data', 'notes'), path.join('codex', 'c2'), '.machine-home-returned'])(
    'cut short at %s, runs again to the same end', async (at) => {
      secrets(inA, { key: 'sk-a' })
      cut.at = at
      await expect(run()).rejects.toThrow('killed')
      cut.at = ''
      expect(marked(inB)).toBe(true)
      await run()
      returned()
      expect(saved(inA).secrets).toEqual({ key: 'system:sk-a' })
      expect(readdirSync(userData, { recursive: true }).filter(name => String(name).endsWith('.returning'))).toEqual([])
    })

  it('seals saved keys with the system\'s protection and names the ones it cannot', async () => {
    secrets(inA, { openai: 'sk-a', before: Buffer.from('system:sk-before'), broken: Buffer.from('not sealed by anyone, at all'), named: Buffer.from('nor is this one, by anyone at all') })
    secrets(inB, { claude: 'sk-b' })
    expect((await run())!.lostKeys).toEqual(['broken', 'Our gateway'])
    expect(saved(inA).secrets).toMatchObject({ openai: 'system:sk-a', before: 'system:sk-before' })
    expect(saved(inB).secrets).toEqual({ claude: 'system:sk-b' })
    expect(JSON.parse(saved(inA).kv)).toEqual({ [path.join(home, 'skill-library', 'imported', 'notes')]: false })
  })

  it('without a system keychain names every saved key, and leaves it as it was', async () => {
    secrets(inA, { openai: 'sk-a' })
    const before = saved(inA).secrets
    expect((await run(system(false)))!.lostKeys).toEqual(['openai'])
    expect(saved(inA).secrets).toEqual(before)
  })

  it('changes nothing while an account is open in another process', async () => {
    const child = path.join(userData, 'accounts', B)
    const other = new AccountInstanceLock()
    expect(other.acquire(child)).toBe(true)
    try { await expect(run()).rejects.toThrow('still running') } finally { other.release() }
    expect(roster()).toEqual({ 'a1': 'old', 'a-deleted-since': 'old', 'b1': 'old' })
    expect(holdDirectory(child)).toBe(true)
  })

  it('brings an imported skill\'s link to the window\'s own copy, and a folder nobody may write to', async () => {
    const imported = inA('home', 'skill-library', 'imported'), here = path.join(home, 'skill-library', 'imported')
    write(path.join(here, '.gugu-skill-0', 'SKILL.md'), 'old skill', OLD)
    symlinkSync(path.join(here, '.gugu-skill-0'), path.join(here, 'notes'), process.platform === 'win32' ? 'junction' : 'dir')
    chmodSync(path.join(here, '.gugu-skill-0'), 0o500)
    write(path.join(imported, '.gugu-skill-1', 'SKILL.md'), 'skill', MID)
    symlinkSync(path.join(imported, '.gugu-skill-1'), path.join(imported, 'notes'), process.platform === 'win32' ? 'junction' : 'dir')
    chmodSync(path.join(imported, '.gugu-skill-1'), 0o500)
    try {
      await run()
      expect(realpathSync(path.join(here, 'notes'))).toBe(realpathSync(path.join(here, '.gugu-skill-1')))
      expect(read(path.join(here, 'notes', 'SKILL.md'))).toBe('skill')
      if (process.platform !== 'win32') {
        expect(readlinkSync(path.join(here, 'notes'))).toBe(path.join(here, '.gugu-skill-1'))
        expect(statSync(path.join(here, '.gugu-skill-1')).mode & 0o777).toBe(0o500)
      }
    } finally {
      for (const dir of [path.join(imported, '.gugu-skill-1'), path.join(here, '.gugu-skill-1'), path.join(here, '.gugu-skill-0')]) if (existsSync(dir)) chmodSync(dir, 0o700)
    }
  })
})
