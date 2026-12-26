import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HOME } from '@gugu/core/local/state/localData'
import { carryMachineHome } from '../../../../apps/desktop/electron/account-process/account-home-carry'

// A computer that ran its accounts in the window kept their agents in the machine's home; an account's own process
// reads only its own home (account-home-carry.ts @@@account-home-carry).
const A = '2d123626-8215-4fa5-93ee-30b05b666453'
const B = '8967eb6a-0000-4000-8000-000000000000'
const OWNER = 'sessionpage_owner_user_id'
let root: string, machine: string, home: string
const write = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text) }
const agent = (id: string, owner?: string) => ({ name: id, agent_type: 'claude', path: `/w/${id}`, gugu_user_id: id, prompt: '', created_at: 1, cache: owner ? { [OWNER]: owner } : {} })
const older = () => true
const roster = (dir: string) => (JSON.parse(readFileSync(path.join(dir, 'agents.json'), 'utf8')) as { agents: { gugu_user_id: string }[] }).agents.map(row => row.gugu_user_id)

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'home-carry-'))
  machine = path.join(root, '.gugu'); home = path.join(root, 'accounts', A, 'home')
  write(path.join(machine, 'agents.json'), JSON.stringify({ agents: [agent('mine', A), agent('theirs', B), agent('unrecorded')] }))
  for (const id of ['mine', 'theirs', 'unrecorded']) write(path.join(machine, 'runtime-sessions', `${id}.json`), `{"token":"${id}"}`)
  write(path.join(machine, 'device-runtime-owner.json'), JSON.stringify({ owner_user_id: A }))
  write(path.join(machine, 'private', 'password-vault', 'v1', A, 'vault.json'), 'mine')
  write(path.join(machine, 'private', 'password-vault', 'v1', B, 'vault.json'), 'theirs')
  write(path.join(machine, 'private', 'password-vault', 'v1', 'sync', 'state.json'), 'sync')
  write(path.join(machine, 'file-revisions', B, 'item'), 'theirs')
  write(path.join(machine, 'platform-access', 'grant.json'), 'access')
  write(path.join(machine, 'agents', 'mine', 'bin', 'claude'), '#!/machine launcher')
  write(path.join(machine, 'auth.json'), 'machine')
  for (const cache of ['file-store', 'file-cache', 'attachments', 'device-reads', 'project-files']) write(path.join(machine, cache, 'blob'), 'cached')
  write(path.join(machine, 'agent-homes', 'claude', '.claude', 'projects', 'w', 'session.jsonl'), 'transcript')
  write(path.join(machine, 'integration-tools', 'dws', 'home', 'sign-in.json'), 'tool sign-in')
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('carrying the machine\'s home into an account\'s', () => {
  it('carries the account\'s agents with their sign-ins and its own data, not another account\'s or the machine\'s', async () => {
    const carried = await carryMachineHome(machine, home, A, older)
    expect(carried).toMatchObject({ agents: 2, bytes: expect.any(Number) as number })
    expect(carried!.bytes).toBeGreaterThan(0)
    expect(roster(home).sort()).toEqual(['mine', 'unrecorded'])
    expect(readFileSync(path.join(home, 'runtime-sessions', 'mine.json'), 'utf8')).toBe('{"token":"mine"}')
    expect(existsSync(path.join(home, 'runtime-sessions', 'unrecorded.json'))).toBe(true)
    expect(existsSync(path.join(home, 'runtime-sessions', 'theirs.json'))).toBe(false)
    // Only the window opens the vault, in the machine's home.
    expect(existsSync(path.join(home, 'private'))).toBe(false)
    expect(existsSync(path.join(home, 'file-revisions', B))).toBe(false)
    expect(readFileSync(path.join(home, 'platform-access', 'grant.json'), 'utf8')).toBe('access')
    for (const machineOnly of ['agents', 'auth.json', 'device-runtime-owner.json']) expect(existsSync(path.join(home, machineOnly))).toBe(false)
    // Caches are fetched again on demand, and can run to gigabytes; the harnesses' homes stay the machine's, for every account.
    for (const cache of ['agent-homes', 'file-store', 'file-cache', 'attachments', 'device-reads', 'project-files']) expect(existsSync(path.join(home, cache))).toBe(false)
    expect(readFileSync(path.join(home, 'integration-tools', 'dws', 'home', 'sign-in.json'), 'utf8')).toBe('tool sign-in')
    expect(roster(machine).sort()).toEqual(['mine', 'theirs', 'unrecorded'])
  })

  it('leaves exactly what is not an account\'s, and carries a name the list does not know', async () => {
    const left = ['acp-bridges', 'agent-homes', 'agents', 'attachments', 'auth.json', 'bin', 'bots', 'cache', 'capability-packages', 'desktop-user-data-path',
      'device-reads', 'device-runtime-owner.json', 'devices', 'engine-pids', 'file-cache', 'file-store', 'private', 'project-files', 'sandboxed-projects', 'terminal-starts']
    // The roster and the sign-ins are carried agent by agent (above).
    const names = [...Object.keys(HOME).filter(name => name !== 'agents.json'), 'from-another-version']
    rmSync(machine, { recursive: true })
    for (const name of names) write(path.join(machine, name), name)
    await carryMachineHome(machine, home, A, older)
    expect(names.filter(name => !existsSync(path.join(home, name))).sort()).toEqual([...left, 'runtime-sessions'].sort())
  })

  it('gives an unrecorded agent only to the account the machine last ran for', async () => {
    const homeB = path.join(root, 'accounts', B, 'home')
    await carryMachineHome(machine, homeB, B, older)
    expect(roster(homeB)).toEqual(['theirs'])
  })

  it('gives an account that never ran in the window the computer\'s id, and none of what the others connected or kept', async () => {
    const C = '9967eb6a-0000-4000-8000-000000000000', homeC = path.join(root, 'accounts', C, 'home')
    write(path.join(machine, 'machine-id'), 'this computer')
    for (const name of ['connection-operations', 'private-service-permissions', 'backups', 'skill-library']) write(path.join(machine, name, 'x'), name)
    write(path.join(machine, 'held-files.json'), '{}')
    await carryMachineHome(machine, homeC, C, () => false)
    expect(readdirSync(homeC).sort()).toEqual(['.machine-home-carried', 'agents.json', 'machine-id'])
    expect(roster(homeC)).toEqual([])
    expect(readFileSync(path.join(homeC, 'machine-id'), 'utf8')).toBe('this computer')
  })

  it('keeps what the account\'s process wrote, and runs once', async () => {
    write(path.join(home, 'agents.json'), JSON.stringify({ agents: [agent('mine', A), agent('new', A)] }))
    write(path.join(home, 'runtime-sessions', 'mine.json'), '{"token":"renewed"}')
    await carryMachineHome(machine, home, A, older)
    expect(roster(home)).toEqual(['mine', 'new', 'unrecorded'])
    expect(readFileSync(path.join(home, 'runtime-sessions', 'mine.json'), 'utf8')).toBe('{"token":"renewed"}')
    write(path.join(machine, 'agents.json'), JSON.stringify({ agents: [agent('later', A)] }))
    expect(await carryMachineHome(machine, home, A, older)).toBeNull()
    expect(roster(home)).toEqual(['mine', 'new', 'unrecorded'])
  })

  it('cut short before its marker, runs again to the same end', async () => {
    await carryMachineHome(machine, home, A, older)
    rmSync(path.join(home, '.machine-home-carried'))
    await carryMachineHome(machine, home, A, older)
    expect(roster(home).sort()).toEqual(['mine', 'unrecorded'])
    expect(existsSync(path.join(home, '.machine-home-carried'))).toBe(true)
  })

  it('takes no half-copied file of a carry cut short for the account\'s', async () => {
    write(path.join(home, '.machine-home-carrying'), 'acc')
    // Two ordinary files whose names look like a copy's: one the account has, one the machine has.
    write(path.join(home, 'platform-access', 'grant.json.carrying'), 'the account\'s own')
    write(path.join(machine, 'platform-access', 'other.json.carrying'), 'the machine\'s')
    await carryMachineHome(machine, home, A, older)
    expect(readFileSync(path.join(home, 'platform-access', 'grant.json'), 'utf8')).toBe('access')
    expect(readFileSync(path.join(home, 'platform-access', 'grant.json.carrying'), 'utf8')).toBe('the account\'s own')
    expect(readFileSync(path.join(home, 'platform-access', 'other.json.carrying'), 'utf8')).toBe('the machine\'s')
    expect(existsSync(path.join(home, '.machine-home-carrying'))).toBe(false)
  })

  // The window writes a file whole under a temporary name in the machine's home while the carry reads it.
  it('passes over what is gone by the time it is read', async () => {
    let writing = true
    const churn = (async () => {
      for (let i = 0; writing; i += 1) {
        const temporary = path.join(machine, 'platform-access', `grant.json.${i}.tmp`)
        writeFileSync(temporary, 'access')
        await new Promise(resolve => setImmediate(resolve))
        renameSync(temporary, path.join(machine, 'platform-access', 'grant.json'))
      }
    })()
    try {
      for (let i = 0; i < 40; i += 1) {
        rmSync(home, { recursive: true, force: true })
        await carryMachineHome(machine, home, A, older)
        expect(readFileSync(path.join(home, 'platform-access', 'grant.json'), 'utf8')).toBe('access')
      }
    } finally {
      writing = false
      await churn
    }
  })

  it('leaves the window free while it copies', async () => {
    for (let i = 0; i < 300; i += 1) write(path.join(machine, 'integration-tools', 'many', String(i)), 'x')
    let turns = 0
    const ticking = setInterval(() => { turns += 1 }, 0)
    await carryMachineHome(machine, home, A, older)
    clearInterval(ticking)
    expect(turns).toBeGreaterThan(1)
  })

  // An imported skill is a link to a hidden folder beside it (skill-library/publish.ts): relative, absolute on Windows.
  it('carries an imported skill\'s link to the account\'s own copy, and a folder nobody may write to', async () => {
    const imported = path.join(machine, 'skill-library', 'imported')
    write(path.join(imported, '.gugu-skill-1', 'SKILL.md'), 'skill')
    symlinkSync(path.join(imported, '.gugu-skill-1'), path.join(imported, 'notes'), process.platform === 'win32' ? 'junction' : 'dir')
    if (process.platform !== 'win32') symlinkSync('.gugu-skill-1', path.join(imported, 'relative'), 'dir')
    symlinkSync(path.join(machine, 'agents', 'mine'), path.join(imported, 'machine'), process.platform === 'win32' ? 'junction' : 'dir')
    chmodSync(path.join(imported, '.gugu-skill-1'), 0o500)
    try {
      await carryMachineHome(machine, home, A, older)
      const carried = path.join(home, 'skill-library', 'imported')
      expect(realpathSync(path.join(carried, 'notes'))).toBe(realpathSync(path.join(carried, '.gugu-skill-1')))
      expect(readFileSync(path.join(carried, 'notes', 'SKILL.md'), 'utf8')).toBe('skill')
      if (process.platform !== 'win32') {
        expect(readlinkSync(path.join(carried, 'relative'))).toBe('.gugu-skill-1')
        expect(statSync(path.join(carried, '.gugu-skill-1')).mode & 0o777).toBe(0o500)
      }
      // What is not carried is still read where it is.
      expect(realpathSync(path.join(carried, 'machine'))).toBe(realpathSync(path.join(machine, 'agents', 'mine')))
    } finally {
      for (const dir of [machine, home]) chmodSync(path.join(dir, 'skill-library', 'imported', '.gugu-skill-1'), 0o700)
    }
  })

  it('on a computer whose machine home has nothing, only marks the account\'s home', async () => {
    await carryMachineHome(path.join(root, 'nowhere'), home, A, older)
    expect(existsSync(path.join(home, '.machine-home-carried'))).toBe(true)
    expect(existsSync(path.join(home, 'agents.json'))).toBe(false)
  })
})
