import Database from 'better-sqlite3'
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DATA } from '@gugu/core/local/state/localData'
import { carryMachineHome, CarryStoppedError } from '../../../../apps/desktop/electron/account-process/account-home-carry'
import { carryWindowData, endWindowTerminals, keepAccountsBefore, usedBefore } from '../../../../apps/desktop/electron/account-process/window-data-carry'
import { makeTmuxSessionName } from '../../../../apps/desktop/electron/session/main/core/pty/tmux-session-name'
import { accountBrowserPrefix } from '../../../../apps/desktop/src/session/shared/browser'
import { appPartition } from '../../../../apps/desktop/src/session/shared/extensions/partition'
import { shortId } from '../../../../apps/desktop/src/session/shared/short-id'
import { claudeKeychainService, createClaudeCredentialStore } from '../../../../apps/desktop/electron/session/main/core/agents/claude-credential-store'

// The window kept every account's Apps, their data, attachments and sign-ins in its own data folder, and the files store
// in the machine's home; an account's process reads only `accounts/<id>` (window-data-carry.ts).
const disk = vi.hoisted(() => ({ free: null as number | null, hardLinks: true, onCopy: null as ((from: string) => void) | null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual,
    statfs: async (at: string) => ({ ...await actual.statfs(at), ...disk.free === null ? {} : { bavail: disk.free, bsize: 1 } }),
    link: (from: string, to: string) => disk.hardLinks ? actual.link(from, to) : Promise.reject(Object.assign(new Error('EXDEV'), { code: 'EXDEV' })),
    copyFile: async (from: string, to: string, mode?: number) => {
      // A disk whose copies share no blocks.
      if (mode === actual.constants.COPYFILE_FICLONE_FORCE) throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' })
      await actual.copyFile(from, to, mode)
      disk.onCopy?.(from)
    } }
})
const A = '2d123626-8215-4fa5-93ee-30b05b666453'
const B = '8967eb6a-0000-4000-8000-000000000000'
const WORK = '564bf3c5-1a20-4bd3-bbcb-9670223fc966', THEIRS = '664bf3c5-1a20-4bd3-bbcb-9670223fc966', NOBODYS = '764bf3c5-1a20-4bd3-bbcb-9670223fc966'
const PICTURE = 'aaaaaaaa-0000-4000-8000-000000000001', THEIR_PICTURE = 'aaaaaaaa-0000-4000-8000-000000000002'
let root: string, machine: string, warned: unknown[]
const account = (id: string) => path.join(root, 'accounts', id)
const write = (text: unknown, ...at: string[]) => {
  const file = path.join(...at)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text))
}
const text = (...at: string[]) => readFileSync(path.join(...at), 'utf8')
const json = (...at: string[]) => JSON.parse(text(...at)) as unknown
const apps = (id: string) => existsSync(path.join(account(id), 'apps')) ? readdirSync(path.join(account(id), 'apps')).filter(name => !name.startsWith('.')).sort() : []
const left = (id = A) => (json(account(id), '.window-data-carried') as { left: string[] }).left
/** The account's sessions, and the connections it added. */
const store = (id: string, sessions: { id: string, at?: string }[], connections: string[] = []) => {
  mkdirSync(account(id), { recursive: true })
  const db = new Database(path.join(account(id), 'gugu4.db'))
  db.exec('CREATE TABLE IF NOT EXISTS sessions (id TEXT, created_at TEXT); CREATE TABLE IF NOT EXISTS provider_accounts (account_id TEXT)')
  for (const session of sessions) db.prepare('INSERT INTO sessions VALUES (?, ?)').run(session.id, session.at ?? '2026-11-01 00:00:00')
  for (const connection of connections) db.prepare('INSERT INTO provider_accounts VALUES (?)').run(connection)
  db.close()
}
const credential = (person: string, expiresAt = 5) => ({ claudeAiOauth: { accessToken: `${person}-${expiresAt}`, expiresAt } })
const putClaude = (data: string, connection: string, person: string, expiresAt = 5) => {
  write(credential(person, expiresAt), data, 'harness-connections', 'claude', connection, '.claude', '.credentials.json')
  write({ oauthAccount: { accountUuid: person } }, data, 'harness-connections', 'claude', connection, '.claude', '.claude.json')
}
const claudeOf = (id: string, connection: string) => {
  const file = path.join(account(id), 'harness-connections', 'claude', connection, '.claude', '.credentials.json')
  return existsSync(file) ? (json(file) as { claudeAiOauth: { accessToken: string } }).claudeAiOauth.accessToken : null
}
const linux = createClaudeCredentialStore({ platform: 'linux' })
/** One start of an account: both halves of its data. */
const start = async (id = A, more: Partial<Parameters<typeof carryWindowData>[0]> = {}) => {
  await carryMachineHome(machine, path.join(account(id), 'home'), id, () => usedBefore(root, machine, id))
  return carryWindowData({ windowData: root, accountData: account(id), machineHome: machine, accountId: id, claude: linux, warn: (_message, detail) => { warned.push(detail.name) }, ...more })
}
/** What Beta made in an account's folder at its first start, with none of the above. */
const startedInBeta = (id: string, defaults = ['computer-use', 'office', 'workspace']) => {
  for (const app of defaults) write('beta', account(id), 'apps', app, 'manifest.json')
  write(['office'], account(id), 'apps', '.dock.json')
  write({ state: 'done', at: '2026-12-22' }, account(id), 'first-run-apps.json')
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'window-carry-')); machine = path.join(root, 'machine'); warned = []
  Object.assign(disk, { free: null, hardLinks: true, onCopy: null })
  write({ owner_user_id: A }, machine, 'device-runtime-owner.json')
  write('a file', machine, 'file-store', 'hash', 'report.pdf')
  chmodSync(path.join(machine, 'file-store', 'hash', 'report.pdf'), 0o444)
  write('edited by hand', machine, 'file-store', '.changed', 'hash', 'report.pdf')
  write('half', machine, 'file-store', 'hash', 'report.pdf.part')
  store(A, [{ id: 'mine' }], [WORK, 'c1', 'native'])
  store(B, [{ id: 'theirs' }], [THEIRS, 'native'])
  for (const app of ['computer-use', 'office', 'workspace', 'prompts', 'data-lens']) write('window', root, 'apps', app, 'manifest.json')
  write(['prompts', 'office'], root, 'apps', '.dock.json')
  write(['data-lens'], root, 'apps', '.disabled-extensions.json')
  write({ prompts: 'market', office: 'market' }, root, 'apps', '.extension-origins.json')
  write({ 'gugu/prompts': { capabilities: ['prompts'], network: [] } }, root, 'apps', '.granted-permissions.json')
  write({ [`${A}/gugu/prompts`]: 'mine', [`${B}/gugu/prompts`]: 'theirs' }, root, 'apps', '.conversation-unread-bindings.json')
  write({ 'files:csv': 'data-lens.table', 'files:docx': 'office.document' }, root, 'apps', '.open-with-defaults.json')
  write('old notes', root, 'extension-data', 'data-lens', 'notes.json')
  write('source', root, 'app-sources', 'mine', 'index.html')
  write({ state: 'done', at: '2026-11-01' }, root, 'first-run-apps.json')
  putClaude(root, WORK, 'ann'); putClaude(root, THEIRS, 'bob'); putClaude(root, NOBODYS, 'cat')
  write('older session', root, 'harness-connections', 'claude', WORK, '.claude', 'projects', 'w', 's.jsonl')
  write({ auth_mode: 'apikey', OPENAI_API_KEY: 'k' }, root, 'harness-connections', 'codex', 'c1', '.codex', 'auth.json')
  write([PICTURE, THEIR_PICTURE].map(id => ({ ref: { id, name: 'p', mimeType: 'image/png' }, source: { kind: 'copy', storedPath: path.join(root, 'acp-attachments', 'objects', id) } })), root, 'acp-attachments', 'index.json')
  for (const id of [PICTURE, THEIR_PICTURE]) write(id, root, 'acp-attachments', 'objects', id)
  write(`{"attachment":"${PICTURE}"}\n`, account(A), 'session-journal', 'mine.v2.jsonl')
  write(`{"attachment":"${THEIR_PICTURE}"}\n`, account(B), 'session-journal', 'theirs.v2.jsonl')
  write([{ text: 'mine, queued' }], root, 'acp-attachments', 'prompt-queues', 'mine.json')
  write([{ text: 'theirs, queued' }], root, 'acp-attachments', 'prompt-queues', 'theirs.json')
  keepAccountsBefore(root, A)
})
afterEach(() => {
  // A case that failed leaves its folder locked, and the next run could not clear it.
  for (const folder of ['accounts', path.join('accounts', A), 'app-sources', 'apps', path.join('harness-connections', 'claude')]) chmodSync(path.join(root, folder), 0o700)
  rmSync(root, { recursive: true, force: true })
})
const asRoot = process.platform === 'win32' || process.getuid?.() === 0

describe('bringing what the window kept into an account', () => {
  it('knows what to do with every kind of the account\'s data in the window\'s folder', async () => {
    // The pages' storage is separated by account where it is; new tasks use the account's folder, older ones their recorded path;
    // the key file is each process's own.
    // What a terminal that outlives the app was started with is made anew: the terminals are ended before the copy.
    const forTerminals = ['custom-model-secret.json', 'endpoints.json', 'extension-gateway-grants.json', 'gugu-mcp-grants.json', 'hook-sources.json', 'integration-mcp-grants.json',
      'platform-relay-secret.json', 'platform-relay-sessions.json']
    const elsewhere = ['Partitions', ...forTerminals, 'task-home', 'task-host-secret.key'].sort()
    for (const name of Object.keys(DATA).filter(name => !existsSync(path.join(root, name)))) write({ from: 'window' }, root, name)
    await start()
    expect(Object.entries(DATA).filter(([name, owner]) => owner === 'account' && !existsSync(path.join(account(A), name))).map(([name]) => name).sort()).toEqual(elsewhere)
    expect(Object.entries(DATA).filter(([name, owner]) => owner !== 'account' && existsSync(path.join(account(A), name))).map(([name]) => name)).toEqual([])
  })

  it('fills in what an account that started in Beta lacks, and leaves what it has', async () => {
    startedInBeta(A)
    // Showing the connection made its folder, with no sign-in.
    write({ theme: 'dark' }, account(A), 'harness-connections', 'claude', WORK, '.claude', '.claude.json')
    await start()
    expect(left()).toEqual([])
    expect(apps(A)).toEqual(['computer-use', 'data-lens', 'office', 'prompts', 'workspace'])
    expect(text(account(A), 'apps', 'office', 'manifest.json')).toBe('beta')
    expect(text(account(A), 'extension-data', 'data-lens', 'notes.json')).toBe('old notes')
    expect(text(account(A), 'app-sources', 'mine', 'index.html')).toBe('source')
    const record = (name: string) => json(account(A), 'apps', name)
    expect(record('.dock.json')).toEqual(['office', 'prompts'])
    expect(record('.disabled-extensions.json')).toEqual(['data-lens'])
    expect(record('.extension-origins.json')).toEqual({ prompts: 'market' })
    expect(record('.granted-permissions.json')).toEqual({ 'gugu/prompts': { capabilities: ['prompts'], network: [] } })
    expect(record('.conversation-unread-bindings.json')).toEqual({ [`${A}/gugu/prompts`]: 'mine' })
    expect(record('.open-with-defaults.json')).toEqual({ 'files:csv': 'data-lens.table' })
    expect(claudeOf(A, WORK)).toBe('ann-5')
    expect(json(account(A), 'harness-connections', 'claude', WORK, '.claude', '.claude.json')).toEqual({ theme: 'dark', oauthAccount: { accountUuid: 'ann' } })
    expect(text(account(A), 'harness-connections', 'claude', WORK, '.claude', 'projects', 'w', 's.jsonl')).toBe('older session')
    expect(existsSync(path.join(account(A), 'harness-connections', 'codex', 'c1', '.codex', 'auth.json'))).toBe(true)
    expect(text(root, 'apps', 'prompts', 'manifest.json')).toBe('window')
  })

  it('does not bring back a default App the person removed in Beta', async () => {
    startedInBeta(A, ['computer-use', 'workspace'])
    await start()
    expect(apps(A)).toEqual(['computer-use', 'data-lens', 'prompts', 'workspace'])
  })

  it('keeps the account\'s App data where both have some, and fills an empty folder', async () => {
    startedInBeta(A)
    write('new notes', account(A), 'extension-data', 'data-lens', 'notes.json')
    write('old sheet', root, 'extension-data', 'office', 'sheet.json')
    mkdirSync(path.join(account(A), 'extension-data', 'office'), { recursive: true })
    await start()
    expect(text(account(A), 'extension-data', 'data-lens', 'notes.json')).toBe('new notes')
    expect(text(account(A), 'extension-data', 'office', 'sheet.json')).toBe('old sheet')
    expect(text(root, 'extension-data', 'data-lens', 'notes.json')).toBe('old notes')
  })

  it.each([[A, B], [B, A]])('gives every account the Apps, and each connection\'s sign-in to the account that added it (%s first)', async (first, second) => {
    await start(first); await start(second)
    expect(apps(B)).toEqual(apps(A))
    expect(text(account(B), 'extension-data', 'data-lens', 'notes.json')).toBe('old notes')
    expect(json(account(B), 'apps', '.conversation-unread-bindings.json')).toEqual({ [`${B}/gugu/prompts`]: 'theirs' })
    const connections = (id: string) => readdirSync(path.join(account(id), 'harness-connections', 'claude'))
    expect([connections(A), connections(B)]).toEqual([[WORK], [THEIRS]])
    expect([claudeOf(A, WORK), claudeOf(B, THEIRS)]).toEqual(['ann-5', 'bob-5'])
    // Nobody's stays where it is.
    expect(existsSync(path.join(root, 'harness-connections', 'claude', NOBODYS))).toBe(true)
    // An account new to its process does not have the default Apps put in again.
    expect(json(account(B), 'first-run-apps.json')).toEqual({ state: 'done', at: '2026-11-01' })
  })

  it.each([[A, B], [B, A]])('gives the terminal\'s sign-in to the account the window last ran for (%s first)', async (first, second) => {
    putClaude(root, 'managed-native', 'dan')
    await start(first); await start(second)
    expect([claudeOf(A, 'managed-native'), claudeOf(B, 'managed-native')]).toEqual(['dan-5', null])
  })

  it.each(['kept in its folder', 'in use'])('leaves the terminal\'s sign-in where it is when it is another account\'s, %s', async (where) => {
    putClaude(root, 'managed-native', 'dan')
    if (where === 'in use') write({ account: B, connectionId: 'native', identity: 'dan' }, machine, 'agent-homes', 'claude', 'live-account.json')
    else putClaude(account(B), 'managed-native', 'dan', 9)
    await start(A); await start(B)
    expect([claudeOf(A, 'managed-native'), claudeOf(B, 'managed-native')]).toEqual([null, where === 'in use' ? null : 'dan-9'])
  })

  it.each([['the newer of one Claude account\'s', 'ann', 3, 'ann-5'], ['the account\'s own where it is newer', 'ann', 9, 'ann-9'], ['the account\'s own where it is another Claude account', 'eve', 3, 'eve-3']])('of two sign-ins of a connection, keeps %s', async (_which, person, expires, kept) => {
    putClaude(account(A), WORK, person, expires)
    await start()
    expect(claudeOf(A, WORK)).toBe(kept)
  })

  it.each([['puts it in use', false, ''], ['leaves the one made since in use', true, A]])('for an account that had opened without its Claude sign-in, %s', async (_what, signedInSince, owner) => {
    const claude = path.join(machine, 'agent-homes', 'claude')
    write({ account: A, connectionId: WORK, identity: '' }, claude, 'live-account.json')
    if (signedInSince) write({ oauthAccount: { accountUuid: 'eve' } }, claude, '.claude', '.claude.json')
    await start()
    expect(claudeOf(A, WORK)).toBe('ann-5')
    expect(json(claude, 'live-account.json')).toEqual({ account: owner, connectionId: WORK, identity: '' })
  })

  it('takes a renewed Codex sign-in, and keeps the account\'s where it is newer', async () => {
    const jwt = `x.${Buffer.from(JSON.stringify({ sub: 'me' })).toString('base64url')}.y`
    const codex = (at: string) => ({ auth_mode: 'chatgpt', tokens: { id_token: jwt }, last_refresh: at })
    const file = ['harness-connections', 'codex', 'c1', '.codex', 'auth.json']
    write(codex('2026-12-20T00:00:00Z'), root, ...file); write(codex('2026-12-10T00:00:00Z'), account(A), ...file)
    await start()
    expect(json(account(A), ...file)).toMatchObject({ last_refresh: '2026-12-20T00:00:00Z' })
    write(codex('2026-12-24T00:00:00Z'), account(A), ...file)
    rmSync(path.join(account(A), '.window-data-carried'))
    await start()
    expect(json(account(A), ...file)).toMatchObject({ last_refresh: '2026-12-24T00:00:00Z' })
  })

  it('runs once: what the person removes afterwards stays removed', async () => {
    await start()
    rmSync(path.join(account(A), 'apps', 'prompts'), { recursive: true })
    expect(await start()).toBeNull()
    expect(apps(A)).not.toContain('prompts')
  })

  it.skipIf(asRoot)('leaves out an App it cannot read, brings the rest, and tries only that one at the next starts', async () => {
    startedInBeta(A)
    const broken = path.join(root, 'apps', 'data-lens', 'manifest.json')
    chmodSync(broken, 0)
    expect(await start()).toMatchObject({ left: ['apps/data-lens'] })
    expect(warned).toEqual(['apps/data-lens'])
    expect(apps(A)).toEqual(['computer-use', 'office', 'prompts', 'workspace'])
    expect(existsSync(path.join(account(A), '.window-data-carrying'))).toBe(false)
    // Removed meanwhile: that one does not come back with it.
    rmSync(path.join(account(A), 'apps', 'prompts'), { recursive: true })
    expect(await start()).toMatchObject({ left: ['apps/data-lens'] })
    expect(warned).toEqual(['apps/data-lens', 'apps/data-lens'])
    chmodSync(broken, 0o600)
    expect(await start()).toMatchObject({ carried: ['apps/data-lens'], left: [] })
    expect(apps(A)).toEqual(['computer-use', 'data-lens', 'office', 'workspace'])
    expect(await start()).toBeNull()
  })

  it.skipIf(asRoot).each(['app-sources', 'apps', path.join('harness-connections', 'claude')])('goes on past a folder it cannot list (%s), and brings only that at the next start', async (folder) => {
    const at = path.join(root, folder), name = folder.replaceAll(path.sep, '/')
    chmodSync(at, 0)
    expect(await start()).toMatchObject({ left: [name] })
    expect(readdirSync(path.join(account(A), 'acp-attachments', 'objects'))).toEqual([PICTURE])
    expect(existsSync(path.join(account(A), 'home', 'file-store', 'hash', 'report.pdf'))).toBe(true)
    // Removed meanwhile, and sent meanwhile.
    rmSync(path.join(account(A), 'extension-data'), { recursive: true, force: true })
    rmSync(path.join(account(A), 'acp-attachments', 'prompt-queues', 'mine.json'))
    chmodSync(at, 0o700)
    expect(await start()).toMatchObject({ left: [] })
    expect(apps(A)).toHaveLength(5)
    expect(text(account(A), 'app-sources', 'mine', 'index.html')).toBe('source')
    expect(claudeOf(A, WORK)).toBe('ann-5')
    expect(existsSync(path.join(account(A), 'extension-data'))).toBe(folder === 'apps')
    expect(existsSync(path.join(account(A), 'acp-attachments', 'prompt-queues', 'mine.json'))).toBe(false)
  })

  it.skipIf(asRoot)('that folder still not to be listed, leaves what the last start left and no more', async () => {
    const broken = path.join(root, 'apps', 'data-lens', 'manifest.json')
    chmodSync(broken, 0)
    await start()
    rmSync(path.join(account(A), 'apps', 'prompts'), { recursive: true })
    chmodSync(path.join(root, 'apps'), 0)
    expect(await start()).toMatchObject({ left: ['apps/data-lens'] })
    chmodSync(path.join(root, 'apps'), 0o700); chmodSync(broken, 0o600)
    expect(await start()).toMatchObject({ left: [] })
    expect(apps(A)).toEqual(['computer-use', 'data-lens', 'office', 'workspace'])
  })

  it.skipIf(asRoot)('does not bring back a removed default App with a folder that could not be listed at first', async () => {
    startedInBeta(A, ['computer-use', 'workspace'])
    chmodSync(path.join(root, 'apps'), 0)
    await start()
    chmodSync(path.join(root, 'apps'), 0o700)
    expect(await start()).toMatchObject({ left: [] })
    expect(apps(A)).toEqual(['computer-use', 'data-lens', 'prompts', 'workspace'])
  })

  it('a damaged marker brings nothing the person removed back', async () => {
    await start()
    rmSync(path.join(account(A), 'apps', 'prompts'), { recursive: true })
    write('{"at":', account(A), '.window-data-carried')
    expect(await start()).toBeNull()
    expect(apps(A)).not.toContain('prompts')
  })

  it('cut short in a connection\'s sign-in, finishes it at the next start', async () => {
    // The account had opened without it: Claude's own settings are there, with nobody in them.
    write({ theme: 'dark' }, account(A), 'harness-connections', 'claude', WORK, '.claude', '.claude.json')
    const cut = { ...linux, write: async (...args: Parameters<typeof linux.write>) => { await linux.write(...args); throw new CarryStoppedError() } }
    await expect(start(A, { claude: cut })).rejects.toThrow()
    await start()
    expect(claudeOf(A, WORK)).toBe('ann-5')
    expect(json(account(A), 'harness-connections', 'claude', WORK, '.claude', '.claude.json')).toEqual({ theme: 'dark', oauthAccount: { accountUuid: 'ann' } })
  })

  it('leaves Apps out rather than bring them without their records', async () => {
    write('', root, 'apps', '.granted-permissions.json')
    const result = await start()
    expect([...result!.left].sort()).toEqual(['computer-use', 'data-lens', 'office', 'prompts', 'workspace'].map(id => `apps/${id}`))
    expect(result!.carried).toContain('harness-connections/codex/c1')
    expect(apps(A)).toEqual([])
    // Not taken for a new account: the default Apps are not put in from the market.
    expect(existsSync(path.join(account(A), 'first-run-apps.json'))).toBe(true)
  })

  it('takes an account without the record of the default Apps for an older one', async () => {
    rmSync(path.join(root, 'first-run-apps.json'))
    await start()
    expect(json(account(A), 'first-run-apps.json')).toEqual({ state: 'existing' })
  })

  it('cut short, goes on where it was and takes nothing half-copied for whole', async () => {
    startedInBeta(A)
    write('half', account(A), '.window-data-carrying', 'manifest.json')
    // The App's data had come over; the App itself had not.
    write(['office', 'prompts'], account(A), 'apps', '.dock.json')
    write('old', root, 'extension-data', 'prompts', 'a.json'); write('old', account(A), 'extension-data', 'prompts', 'a.json')
    await start()
    expect(text(account(A), 'apps', 'prompts', 'manifest.json')).toBe('window')
    expect(json(account(A), 'apps', '.dock.json')).toEqual(['office', 'prompts'])
    expect(existsSync(path.join(account(A), '.window-data-carrying'))).toBe(false)
  })

  describe('an App source the account has too', () => {
    const list = () => json(account(A), 'app-sources', '.brought.json')
    beforeEach(() => write('other source', root, 'app-sources', 'other', 'index.html'))

    it('stays the account\'s own, and is not among those that came', async () => {
      write('own', account(A), 'app-sources', 'mine', 'index.html')
      let said: Record<string, unknown> = {}
      await start(A, { warn: (_message, detail) => { warned.push(detail.name); said = detail } })
      expect(said).toEqual({ name: 'mine', before: path.join(root, 'app-sources', 'mine') })
      expect([text(account(A), 'app-sources', 'mine', 'index.html'), text(account(A), 'app-sources', 'other', 'index.html')]).toEqual(['own', 'other source'])
      expect([list(), warned, left()]).toEqual([['other'], ['mine'], []])
    })

    it.each(['["no', '5'])('comes where the list is damaged (%s), and is on it again', async (damaged) => {
      write(damaged, account(A), 'app-sources', '.brought.json')
      await start()
      expect([list(), left()]).toEqual([['mine', 'other'], []])
    })

    it('is one that came, when it is there from a carry cut short', async () => {
      const there = path.join(account(A), 'app-sources', 'mine')
      await expect(start(A, { stopped: () => existsSync(there) })).rejects.toThrow(CarryStoppedError)
      expect([existsSync(there), existsSync(path.join(account(A), 'app-sources', 'other'))]).toEqual([true, false])
      await start()
      expect([list(), warned]).toEqual([['mine', 'other'], []])
    })

    it('is the account\'s own, when it could not come at first and the account made one meanwhile', async () => {
      disk.onCopy = from => { if (from.includes('app-sources')) throw new Error('EIO') }
      await start()
      expect(left().sort()).toEqual(['app-sources/mine', 'app-sources/other'])
      Object.assign(disk, { onCopy: null }); warned = []
      write('own', account(A), 'app-sources', 'mine', 'index.html')
      await start()
      expect([list(), warned, text(account(A), 'app-sources', 'mine', 'index.html')]).toEqual([['other'], ['mine'], 'own'])
    })
  })

  it('stops when the account is left, without its marker, and goes on at the next start', async () => {
    let asked = 0
    await expect(start(A, { stopped: () => ++asked > 8 })).rejects.toThrow()
    expect(existsSync(path.join(account(A), '.window-data-carried'))).toBe(false)
    await start()
    expect(apps(A)).toEqual(['computer-use', 'data-lens', 'office', 'prompts', 'workspace'])
    expect(left()).toEqual([])
  })

  it('leaves out what is being written to, and brings it at the next start', async () => {
    const notes = path.join(root, 'extension-data', 'data-lens', 'notes.json')
    disk.onCopy = (from) => { if (from === notes) appendFileSync(notes, '+') }
    expect(await start()).toMatchObject({ left: ['apps/data-lens'] })
    expect(existsSync(path.join(account(A), 'extension-data', 'data-lens'))).toBe(false)
    expect(readdirSync(account(A)).filter(name => name.startsWith('.window-data-carrying'))).toEqual([])
    disk.onCopy = null
    expect(await start()).toMatchObject({ left: [] })
    expect(text(account(A), 'extension-data', 'data-lens', 'notes.json')).toBe('old notes+')
  })

  describe('who gets it', () => {
    it('an account new to this computer gets nothing', async () => {
      const C = '9967eb6a-0000-4000-8000-000000000000'
      store(C, [])
      keepAccountsBefore(root, C)
      expect(await start(C)).toMatchObject({ carried: [], left: [] })
      expect(readdirSync(account(C)).sort()).toEqual(['.window-data-carried', 'gugu4.db', 'home'])
    })

    // Every folder and file is of today, as after a restore or a move to another computer: only what they say tells.
    describe('where the data folder was restored from a backup', () => {
      const [AGENT, SESSION, LATER] = ['a', 'b', 'c'].map(letter => `${letter.repeat(8)}-0000-4000-8000-000000000000`) as [string, string, string]
      beforeEach(() => {
        write({ agents: [{ gugu_user_id: 'x', cache: { sessionpage_owner_user_id: AGENT } }] }, machine, 'agents.json')
        store(AGENT, []); store(SESSION, [{ id: 's', at: '2026-12-01 00:00:00' }]); store(LATER, [{ id: 's', at: '2026-12-23 00:00:00' }])
        for (const [id, at] of [[AGENT, '2026-12-22T00:00:00Z'], [SESSION, '2026-12-22T10:00:00Z'], [LATER, '2026-12-23T00:00:00Z']] as const) {
          write(`${at}\n`, account(id), 'home', '.machine-home-carried')
        }
        rmSync(path.join(root, 'accounts-before.json'))
        keepAccountsBefore(root, LATER)
      })

      it.each([['an agent', AGENT], ['a session', SESSION]])('an account with %s from before still gets it', async (_what, id) => {
        await start(id)
        expect(apps(id)).toHaveLength(5)
      })

      it('an account that came after still gets nothing', async () => {
        await start(LATER)
        expect(apps(LATER)).toEqual([])
      })
    })

    it.each(['', '{"accounts":['])('with the kept list damaged (%j), it is made again at the next launch, and a new account still gets nothing', async (damaged) => {
      const C = '9967eb6a-0000-4000-8000-000000000000'
      write(damaged, root, 'accounts-before.json')
      keepAccountsBefore(root, A)
      await start(A)
      write(damaged, root, 'accounts-before.json')
      store(C, [])
      // Not made again yet: the account opens all the same, without the others' things.
      expect(await start(C)).toMatchObject({ carried: [], left: [] })
      rmSync(path.join(account(C), '.window-data-carried'))
      keepAccountsBefore(root, C)
      await start(C)
      expect([apps(A).length, apps(C).length]).toEqual([5, 0])
    })

    describe('where the list of the accounts from before is not on the disk', () => {
      const C = '9967eb6a-0000-4000-8000-000000000000', list = () => path.join(root, 'accounts-before.json')
      const notWritten = () => { rmSync(list(), { force: true }); mkdirSync(`${list()}.next`); expect(() => keepAccountsBefore(root, A)).toThrow() }

      it('not written, or not to be read: this start knows it all the same', async () => {
        notWritten()
        await start(A)
        rmSync(`${list()}.next`, { recursive: true }); mkdirSync(list())
        await start(B)
        store(C, [])
        await start(C)
        expect([apps(A).length, apps(B).length, apps(C).length]).toEqual([5, 5, 0])
      })

      it('nor known to this start: nothing is brought, taken out or marked, and the next start does it', async () => {
        const tool = ['home', 'integration-tools', 'dws', 'home', 'token']
        for (const home of [path.join(machine, ...tool.slice(1)), path.join(account(A), ...tool)]) write('t', home)
        write('{', list())
        // Another folder: what this file's earlier starts found is of the first.
        const before = root
        root = `${root}-moved`; machine = path.join(root, 'machine')
        renameSync(before, root)
        expect(await start(A)).toBeNull()
        expect(warned).toEqual(['accounts-before.json'])
        expect(apps(A)).toEqual([])
        expect(existsSync(path.join(account(A), ...tool))).toBe(true)
        expect(['.window-data-carried', path.join('home', '.machine-home-carried')].filter(name => existsSync(path.join(account(A), name)))).toEqual([])
        keepAccountsBefore(root, A)
        await start(A)
        expect(apps(A)).toHaveLength(5)
        expect(existsSync(path.join(account(A), ...tool))).toBe(true)
      })

      it.each([['had its first start', true], ['had only its folder made', false]])('not written, and a new account came since (%s): made again, it is not in it', async (_what, started) => {
        notWritten()
        mkdirSync(account(C), { recursive: true })
        if (started) { store(C, []); await start(C) }
        rmSync(`${list()}.next`, { recursive: true })
        expect(keepAccountsBefore(root, C)).toBe(false)
        await start(C); await start(A); await start(B)
        expect([apps(C).length, apps(A).length, apps(B).length]).toEqual([0, 5, 5])
      })

      describe('at one launch, and is made again at the next', () => {
        // Another folder stands for another launch: what this file's earlier ones found is of the first.
        const launch = (signedIn: string) => {
          const before = root
          root = `${root}-next`; machine = path.join(root, 'machine')
          renameSync(before, root)
          keepAccountsBefore(root, signedIn)
        }
        const accounts = (mode: number) => chmodSync(path.join(root, 'accounts'), mode)
        const marks = (id: string) => ['.window-data-carried', path.join('home', '.machine-home-carried')].filter(name => existsSync(path.join(account(id), name)))
        /** The new account's first start, and what its process made then. */
        const newAccountRuns = async () => {
          mkdirSync(account(C), { recursive: true })
          await start(C)
          store(C, [{ id: 'new', at: '2026-12-25 00:00:00' }])
        }
        const allButTheNewOne = async () => {
          for (const id of [C, A, B]) await start(id)
          expect([apps(C).length, apps(A).length, apps(B).length]).toEqual([0, 5, 5])
          expect(existsSync(path.join(account(C), 'home', 'file-store'))).toBe(false)
        }

        it.skipIf(asRoot)('the accounts could not be read, then a new one signed in and ran: it is still a new one', async () => {
          rmSync(list()); accounts(0o300)
          expect(() => launch(A)).toThrow('EACCES')
          accounts(0o700)
          await newAccountRuns()
          launch(C)
          await allButTheNewOne()
        })

        it.each(['damaged', 'gone'])('the list was there, then %s before a new one signed in and ran: it is still a new one', async (how) => {
          launch(A)
          if (how === 'gone') rmSync(list()); else write('{', list())
          await newAccountRuns()
          launch(C)
          await allButTheNewOne()
        })

        it.skipIf(asRoot)('an older account could not be read, nor when it signed in: nothing is brought or marked until it can', async () => {
          rmSync(list()); chmodSync(account(A), 0o600)
          expect(() => launch(A)).toThrow('EACCES')
          expect(usedBefore(root, machine, A)).toBeNull()
          await expect(start(A)).rejects.toThrow('EACCES')
          chmodSync(account(A), 0o700)
          expect([marks(A), apps(A)]).toEqual([[], []])
          launch(A)
          await allButTheNewOne()
        })

        it.skipIf(asRoot)('the accounts could not be read, but could when an older one signed in: it gets everything at the next', async () => {
          rmSync(list()); accounts(0o300)
          expect(() => launch(A)).toThrow('EACCES')
          accounts(0o700)
          expect(await start(A)).toBeNull()
          expect([marks(A), apps(A)]).toEqual([[], []])
          launch(A)
          await allButTheNewOne()
        })
      })

      it.skipIf(asRoot)('is not made without an account that cannot be read, which would then count as new', () => {
        rmSync(list()); chmodSync(account(A), 0o600)
        expect(() => keepAccountsBefore(root, B)).toThrow('EACCES')
        expect(existsSync(list())).toBe(false)
      })
    })

    it.skipIf(asRoot)('not known of an account whose sessions cannot be read, though the list is there', () => {
      write({ accounts: [], since: Date.now() }, root, 'accounts-before.json')
      expect(usedBefore(root, machine, A)).toBe(true)
      chmodSync(path.join(account(A), 'gugu4.db'), 0)
      expect(usedBefore(root, machine, A)).toBeNull()
    })

    it('an account signed in at the first start whose sessions are still the shared ones, and says so', () => {
      const C = '9967eb6a-0000-4000-8000-000000000000'
      rmSync(path.join(root, 'accounts-before.json'))
      for (const id of [A, B]) rmSync(path.join(account(id), 'gugu4.db'))
      expect(keepAccountsBefore(root, C)).toBe(true)
      expect(usedBefore(root, machine, C)).toBe(true)
    })

    it('not an account signed in without a folder where another has sessions of its own: they were split before it came', async () => {
      const C = '9967eb6a-0000-4000-8000-000000000000'
      rmSync(path.join(root, 'accounts-before.json'))
      expect(keepAccountsBefore(root, C)).toBe(false)
      store(C, [])
      await start(C)
      expect(apps(C)).toEqual([])
    })

    it('an account whose folder was made before any had a process, whatever is in it', async () => {
      const [OLD, NEW] = ['b967eb6a-0000-4000-8000-000000000000', 'c967eb6a-0000-4000-8000-000000000000']
      store(OLD, []); store(NEW, [])
      // Both folders are made now: before the first process in one case, with it in the other.
      write({ accounts: [OLD, NEW], since: Date.now() + 5 * 60_000 }, root, 'accounts-before.json')
      await start(OLD)
      write({ accounts: [OLD, NEW], since: Date.now() }, root, 'accounts-before.json')
      await start(NEW)
      expect([apps(OLD).length, apps(NEW).length]).toEqual([5, 0])
    })

    it('an account the shared sessions were found to belong to when they were split', async () => {
      const C = '9967eb6a-0000-4000-8000-000000000000', D = 'a967eb6a-0000-4000-8000-000000000000'
      write({ accounts: [C, D], found: [C] }, root, 'legacy-session-data', 'summary.json')
      store(C, []); store(D, [])
      await start(C); await start(D)
      expect([apps(C).length, apps(D).length]).toEqual([5, 0])
    })
  })

  describe('what pages saved', () => {
    const MINE = 'dddddddd-0000-4000-8000-000000000001', THEIR = 'dddddddd-0000-4000-8000-000000000002'
    const page = (name: string, ...rest: string[]) => path.join(root, 'Partitions', name, ...rest)
    // The window has renamed its browser folders before any account's process starts (browser.ts): these are its own.
    const CHAT = 'dddddddd-0000-4000-8000-000000000003'
    const [mineKey, theirKey, chatKey] = [MINE, THEIR, CHAT].map(shortId) as [string, string, string]
    const notes = appPartition('notes', null).slice('persist:'.length)
    const ownNotes = (id: string) => appPartition('notes', id).slice('persist:'.length)
    const had = [notes, 'b-p', 'b-p-work', `b-i-${mineKey}`, `b-i-${theirKey}`, `b-c-${chatKey}`]
    const ownDir = (id: string, rest: string) => `${accountBrowserPrefix(id).slice('persist:'.length)}${rest}`
    /** An account's own, by the name its pages open, and whose words are in it. */
    const of = (id: string) => Object.fromEntries(readdirSync(path.join(root, 'Partitions')).filter(name => name === ownNotes(id) || name.startsWith(ownDir(id, ''))).sort()
      .map(name => [name.replace(ownNotes(id), 'app notes').replace(ownDir(id, ''), ''), text(page(name, 'Local Storage', 'words'))]))
    // The chat's page had no session: it goes as the websites' do.
    const lastInUse = { 'app notes': notes, p: 'b-p', 'p-work': 'b-p-work', [`i-${mineKey}`]: had[3], [`i-${chatKey}`]: had[5] }
    beforeEach(() => {
      store(A, [{ id: MINE }]); store(B, [{ id: THEIR }])
      for (const name of had) write(name, page(name, 'Local Storage', 'words'))
    })

    it('an App’s is each older account’s, a website’s the one’s signed in then, an isolated page’s its session’s; what was there stays', async () => {
      write('pictures', page(notes, 'Cache', 'f_0001'))
      write('worker', page(notes, 'Service Worker', 'ScriptCache', 'index'))
      const C = '9967eb6a-0000-4000-8000-000000000000'
      await start(A); await start(B)
      // One new to this computer has no sessions yet when it first starts.
      await start(C)
      expect(of(A)).toEqual(lastInUse)
      expect(of(B)).toEqual({ 'app notes': notes, [`i-${theirKey}`]: had[4] })
      expect(of(C)).toEqual({})
      expect(readdirSync(page(ownNotes(A))).sort()).toEqual(['Local Storage', 'Service Worker'])
      expect(text(page(ownNotes(A), 'Service Worker', 'ScriptCache', 'index'))).toBe('worker')
      expect(had.map(name => text(page(name, 'Local Storage', 'words')))).toEqual(had)
    })

    it('are brought to every account that ran while they were the computer’s, and websites’ to the one signed in at the update; to none that comes after', async () => {
      const [C, NEW] = ['9967eb6a-0000-4000-8000-000000000000', 'a967eb6a-0000-4000-8000-000000000000']
      // A record and marks of a build whose accounts shared the pages; C came with it, and was the last one shown.
      write({ accounts: [A, B], since: null }, root, 'accounts-before.json')
      store(C, [])
      for (const id of [A, C]) write({ at: '2026-12-26', left: [] }, account(id), '.window-data-carried')
      keepAccountsBefore(root, C)
      keepAccountsBefore(root, A)
      await start(A); await start(C); await start(NEW)
      const { 'app notes': app, [`i-${mineKey}`]: mine, ...websites } = lastInUse
      expect([of(A), of(C), of(NEW)]).toEqual([{ 'app notes': app, [`i-${mineKey}`]: mine }, { 'app notes': app, ...websites }, {}])
      expect([apps(A), apps(C)]).toEqual([[], []])
      // Done: what the person clears later does not come back.
      rmSync(page(ownDir(C, 'p')), { recursive: true })
      expect(await start(C)).toBeNull()
      expect(of(C)).not.toHaveProperty('p')
    })

    it('websites’ wait for the record of who was signed in', async () => {
      write({ accounts: [A, B], since: null }, root, 'accounts-before.json')
      expect((await start(A))!.left).toEqual([`Partitions/b-c-${chatKey}`, 'Partitions/b-p', 'Partitions/b-p-work'])
      keepAccountsBefore(root, A)
      await start(A)
      expect(of(A)).toEqual(lastInUse)
    })

    it('what an earlier build could not bring is tried again under the name its folder has now', async () => {
      keepAccountsBefore(root, A)
      write({ at: '2026-12-27', left: ['Partitions/gugu-browser-profile'], pages: true }, account(A), '.window-data-carried')
      expect(await start(A)).toMatchObject({ carried: ['Partitions/b-p'], left: [] })
      expect(of(A)).toEqual({ p: 'b-p' })
    })

    it('what an earlier build could not bring of an App’s is found under its name now', async () => {
      write({ at: '2026-12-27', left: ['Partitions/gugu-extension-notes'], pages: true }, account(A), '.window-data-carried')
      expect(await start(A)).toMatchObject({ carried: [`Partitions/${notes}`], left: [] })
      expect(of(A)).toEqual({ 'app notes': notes })
    })

    it('cut short: the next start brings the rest before any page is drawn, and keeps what an account saved since', async () => {
      disk.onCopy = (from) => { if (from.includes(notes)) appendFileSync(from, '+') }
      expect(await start(A)).toMatchObject({ left: [`Partitions/${notes}`] })
      expect(of(A)).not.toHaveProperty('app notes')
      write('since', page(ownDir(A, 'p'), 'Local Storage', 'words'))
      disk.onCopy = null
      expect(await start(A)).toMatchObject({ carried: [`Partitions/${notes}`], left: [] })
      expect(of(A)).toMatchObject({ 'app notes': `${notes}+`, p: 'since' })
    })

    it('do not fit on the disk: the account opens all the same, and has them once they do', async () => {
      disk.free = 0
      write('x'.repeat(11 * 1024 * 1024), page('b-p', 'IndexedDB', 'big'))
      expect((await start(A))!.left).toContain('Partitions/b-p')
      expect(of(A)).not.toHaveProperty('p')
      disk.free = null
      await start(A)
      expect(of(A)).toEqual(lastInUse)
    })
  })

  describe('attachments and queues', () => {
    it('go with the sessions that name them, at their new path', async () => {
      await start(A); await start(B)
      for (const [id, picture, session] of [[A, PICTURE, 'mine'], [B, THEIR_PICTURE, 'theirs']] as const) {
        const at = path.join(account(id), 'acp-attachments')
        expect(readdirSync(path.join(at, 'objects'))).toEqual([picture])
        expect(json(at, 'index.json')).toMatchObject([{ ref: { id: picture }, source: { storedPath: path.join(at, 'objects', picture) } }])
        expect(readdirSync(path.join(at, 'prompt-queues'))).toEqual([`${session}.json`])
      }
    })

    it('take along a picture that only a message still queued names, unless that message stays behind', async () => {
      const QUEUED = 'aaaaaaaa-0000-4000-8000-000000000003', LATE = 'aaaaaaaa-0000-4000-8000-000000000004'
      const index = json(root, 'acp-attachments', 'index.json') as unknown[]
      write([...index, ...[QUEUED, LATE].map(id => ({ ref: { id }, source: { kind: 'copy', storedPath: path.join(root, 'acp-attachments', 'objects', id) } }))], root, 'acp-attachments', 'index.json')
      for (const id of [QUEUED, LATE]) write(id, root, 'acp-attachments', 'objects', id)
      for (const [session, id] of [['mine', QUEUED], ['theirs', LATE]] as const) write([{ text: 'look', attachments: [{ id }] }], root, 'acp-attachments', 'prompt-queues', `${session}.json`)
      await carryMachineHome(machine, path.join(account(B), 'home'), B, () => usedBefore(root, machine, B))
      write(new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString(), account(B), 'home', '.machine-home-carried')
      await start(A); await start(B)
      const brought = (id: string) => (json(account(id), 'acp-attachments', 'index.json') as { ref: { id: string } }[]).map(one => one.ref.id)
      expect([brought(A), brought(B)]).toEqual([[PICTURE, QUEUED], [THEIR_PICTURE]])
      expect(text(account(A), 'acp-attachments', 'objects', QUEUED)).toBe(QUEUED)
    })

    it('are added to what the account has', async () => {
      write([{ ref: { id: 'new' }, source: { kind: 'copy', storedPath: 'x' } }], account(A), 'acp-attachments', 'index.json')
      await start()
      expect((json(account(A), 'acp-attachments', 'index.json') as { ref: { id: string } }[]).map(one => one.ref.id)).toEqual(['new', PICTURE])
    })

    it.skipIf(asRoot)('are each brought by themselves: what was sent since is not queued again with one that failed', async () => {
      store(A, [{ id: 'second' }])
      write([{ text: 'second, queued' }], root, 'acp-attachments', 'prompt-queues', 'second.json')
      const second = path.join(root, 'acp-attachments', 'prompt-queues', 'second.json'), queued = path.join(account(A), 'acp-attachments', 'prompt-queues')
      // Readable for what it names, gone bad for the copy.
      disk.onCopy = (from) => { if (from === second) throw new Error('EIO') }
      expect(await start()).toMatchObject({ left: ['acp-attachments/second.json'] })
      expect(readdirSync(queued)).toEqual(['mine.json'])
      rmSync(path.join(queued, 'mine.json'))
      disk.onCopy = null
      expect(await start()).toMatchObject({ carried: ['acp-attachments/second.json'], left: [] })
      expect(readdirSync(queued)).toEqual(['second.json'])
    })

    it('leaves what was queued days before where it is', async () => {
      await carryMachineHome(machine, path.join(account(A), 'home'), A, () => usedBefore(root, machine, A))
      write(new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString(), account(A), 'home', '.machine-home-carried')
      await start()
      expect(existsSync(path.join(account(A), 'acp-attachments', 'prompt-queues'))).toBe(false)
      expect(warned).toEqual(['prompt-queues'])
      expect(existsSync(path.join(root, 'acp-attachments', 'prompt-queues', 'mine.json'))).toBe(true)
    })
  })

  describe('the files store and the disk', () => {
    const file = (home: string) => path.join(home, 'file-store', 'hash', 'report.pdf')
    it('is one file under each account\'s name, which outlives the others; but for those someone changed', async () => {
      await start(A); await start(B)
      const home = (id: string) => path.join(account(id), 'home')
      expect(statSync(file(home(A))).ino).toBe(statSync(file(machine)).ino)
      expect(statSync(path.join(home(A), 'file-store', '.changed', 'hash', 'report.pdf')).ino).not.toBe(statSync(path.join(machine, 'file-store', '.changed', 'hash', 'report.pdf')).ino)
      expect(existsSync(`${file(home(A))}.part`)).toBe(false)
      rmSync(home(A), { recursive: true }); rmSync(path.join(machine, 'file-store'), { recursive: true })
      expect(text(file(home(B)))).toBe('a file')
    })

    it('is copied where the disk makes no second name', async () => {
      disk.hardLinks = false
      await start()
      expect(statSync(file(path.join(account(A), 'home'))).ino).not.toBe(statSync(file(machine)).ino)
      expect(left()).toEqual([])
    })

    it('leaves out what does not fit, before copying any of it, and brings it once it does', async () => {
      disk.hardLinks = false
      disk.free = 1000 * 1024 * 1024
      writeFileSync(path.join(root, 'extension-data', 'data-lens', 'big'), Buffer.alloc(11 * 1024 * 1024))
      write('x', machine, 'file-store', 'big', 'film.mp4')
      writeFileSync(path.join(machine, 'file-store', 'big', 'film.mp4'), Buffer.alloc(11 * 1024 * 1024))
      expect(await start()).toMatchObject({ left: ['apps/data-lens', 'file-store'] })
      expect(readdirSync(path.join(account(A), 'home', 'file-store'))).toEqual([])
      expect(apps(A)).toContain('prompts')
      // What is small still comes: a full disk is no reason to sign in again.
      expect(claudeOf(A, WORK)).toBe('ann-5')
      disk.free = null
      expect(await start()).toMatchObject({ left: [] })
      expect(existsSync(file(path.join(account(A), 'home')))).toBe(true)
    })
  })

  it.skipIf(process.platform === 'win32')('copies an App\'s links as links: into the account\'s copy where the link led into what is brought', async () => {
    const modules = path.join(root, 'app-sources', 'mine', 'node_modules')
    write('tool', modules, 'tool', 'index.js')
    symlinkSync('tool', path.join(modules, 'relative'))
    symlinkSync(path.join(modules, 'tool'), path.join(modules, 'absolute'))
    symlinkSync('/usr', path.join(modules, 'outside'))
    symlinkSync('gone', path.join(modules, 'broken'))
    await start()
    expect(left()).toEqual([])
    const carried = path.join(account(A), 'app-sources', 'mine', 'node_modules')
    expect(['relative', 'absolute', 'outside', 'broken'].map(name => readlinkSync(path.join(carried, name)))).toEqual(['tool', path.join(carried, 'tool'), '/usr', 'gone'])
    expect(lstatSync(path.join(carried, 'tool')).isDirectory()).toBe(true)
  })

  it('takes the other accounts\' vault sync out of the account\'s folder, where the computer has it', async () => {
    const sync = (home: string, id: string) => path.join(home, 'private', 'password-vault', 'v1', 'sync', id, 'state.json')
    const home = path.join(account(A), 'home'), other = '9967eb6a-0000-4000-8000-000000000000'
    for (const id of [A, B, other]) write(id, sync(home, id))
    write(B, sync(machine, B))
    await start()
    expect([A, B, other].map(id => existsSync(sync(home, id)))).toEqual([true, false, true])
    expect(existsSync(sync(machine, B))).toBe(true)
    expect(warned).toEqual([`vault sync ${other}`])
  })

  describe('what an earlier version gave a new account of the others\' sign-ins and grants', () => {
    const NEW = '9967eb6a-0000-4000-8000-000000000000'
    const at = {
      signIn: ['integration-tools', 'dws', 'home', 'keychain', 'token'], program: ['integration-tools', 'dws', '1.0', 'bin', 'dws'],
      access: ['platform-access', 's.json'], operation: ['connection-operations', 'k.json'], service: ['private-service-permissions', 'p.json'],
      backup: ['backups', 'assistant-project-registrations', 'b.json'], held: ['held-files.json'],
    }
    const kept = (id: string) => Object.entries(at).filter(([, file]) => existsSync(path.join(account(id), 'home', ...file))).map(([name]) => name)
    const copied = (id: string) => {
      store(id, [])
      for (const file of Object.values(at)) for (const home of [machine, path.join(account(id), 'home')]) write(file.join(' '), home, ...file)
      write('2026-12-23T00:00:00Z\n', account(id), 'home', '.machine-home-carried')
      rmSync(path.join(root, 'accounts-before.json'), { force: true })
      keepAccountsBefore(root, id)
    }

    it('goes while it is as it was copied; the program stays, and the computer\'s own', async () => {
      copied(NEW)
      expect(await start(NEW)).toMatchObject({ carried: ['others'], left: [] })
      expect(kept(NEW)).toEqual(['program'])
      expect(warned).toEqual([[at.held, at.signIn.slice(0, 3), at.access, at.operation, at.service, at.backup.slice(0, 2)].map(file => path.join(...file)).join(', ')])
      for (const file of Object.values(at)) expect(existsSync(path.join(machine, ...file))).toBe(true)
    })

    it('stays where one byte is another, where it has more, and where the computer has it no more', async () => {
      copied(NEW)
      write(at.access.join('_'), account(NEW), 'home', ...at.access)
      write('made since', account(NEW), 'home', 'integration-tools', 'dws', 'home', 'config.json')
      rmSync(path.join(machine, ...at.service))
      await start(NEW)
      expect(kept(NEW)).toEqual(['signIn', 'program', 'access', 'service'])
    })

    it('stays with an account that ran in the window', async () => {
      copied(A)
      await start(A)
      expect(kept(A)).toEqual(Object.keys(at))
    })
  })

  it('on a Mac, copies the keychain entry to the name the account\'s folder gives it', async () => {
    rmSync(path.join(root, 'harness-connections', 'claude', WORK, '.claude', '.credentials.json'))
    const service = (data: string) => claudeKeychainService({ root: path.join(data, 'harness-connections', 'claude', WORK, '.claude'), suffixed: true })
    const saved = JSON.stringify(credential('ann')), items = new Map([[service(root), saved]])
    const claude = createClaudeCredentialStore({ platform: 'darwin', account: 'me', security: {
      find: args => Promise.resolve(items.get(args[args.indexOf('-s') + 1]!) ?? null),
      interactive: command => { const [, name, hex] = /-s "([^"]+)" -X (\w+)/.exec(command)!; items.set(name!, Buffer.from(hex!, 'hex').toString()); return Promise.resolve() },
      run: () => Promise.reject(new Error('not used')),
    } })
    await start(A, { claude })
    expect(items.get(service(account(A)))).toBe(saved)
    expect(items.get(service(root))).toBe(saved)
  })
})

describe('the terminals the window had started', () => {
  const terminal = (scope: string) => makeTmuxSessionName(`project:${scope}:${scope}`)
  /** A tmux server: which session each process group is of; those named `stays` end only when killed, `forever` never. */
  const server = (groups: Record<number, string>, how: { stays?: number[], forever?: number[], list?: Error, own?: boolean } = {}) => {
    const alive = new Set(Object.keys(groups).map(Number)), said: string[] = []
    return { said, alive, tmux: {
      ownServer: () => how.own ?? true,
      tmux: async ([command, , name]: string[]) => {
        said.push(command)
        if (command === 'list-panes') {
          if (how.list) throw how.list
          return `${Object.entries(groups).map(([pid, session]) => `${session} ${pid}`).join('\n')}\n`
        }
        for (const [pid, session] of Object.entries(groups)) if (session === name && ![...how.stays ?? [], ...how.forever ?? []].includes(Number(pid))) alive.delete(Number(pid))
        return ''
      },
      isPidAlive: (pid: number) => alive.has(pid), isGroupAlive: (pgid: number) => alive.has(pgid),
      signalGroup: (pid: number, signal: string) => { said.push(`${signal} ${pid}`); if (!how.forever?.includes(pid)) alive.delete(pid) },
      scratchDir: () => root, sleep: async () => undefined,
    } }
  }
  const end = (at: ReturnType<typeof server>, id = A) => endWindowTerminals(account(id), at.tmux)
  beforeEach(() => { store(A, [{ id: 'mine' }]); store(B, [{ id: 'theirs' }]) })

  it('end before the copy, with the engine behind them, and nobody else\'s', async () => {
    const at = server({ 11: terminal('mine'), 12: terminal('mine').replace('gugu-', 'gugubk-'), 13: terminal('theirs'), 14: terminal('of another Gugu'), 15: 'work', 16: 'gugu-notes' })
    expect(await end(at)).toBe(2)
    expect([...at.alive]).toEqual([13, 14, 15, 16])
    expect(at.said.some(one => one.startsWith('SIG'))).toBe(false)
  })

  it('are killed when they do not end, and one that stays is told', async () => {
    const at = server({ 11: terminal('mine'), 12: terminal('mine').replace('gugu-', 'gugubk-') }, { stays: [11], forever: [12] })
    await expect(end(at)).rejects.toThrow('1 of 2 are still running')
    expect(at.said.filter(one => one.startsWith('SIG'))).toEqual(['SIGKILL 11', 'SIGKILL 12'])
    await expect(end(server({}, { list: new Error('tmux: spawn failed') }))).rejects.toThrow('spawn failed')
  })

  it('end once, only in Gugu\'s own tmux server, and none running is nothing to say', async () => {
    const notOurs = server({ 11: terminal('mine') }, { own: false })
    expect(await end(notOurs)).toBe(0)
    expect(notOurs.said).toEqual([])
    expect(await end(server({}, { list: new Error('no server running on /tmp/tmux-1/gugu') }))).toBe(0)
    await start()
    const later = server({ 11: terminal('mine') })
    expect(await end(later)).toBe(0)
    expect(later.said).toEqual([])
  })
})
