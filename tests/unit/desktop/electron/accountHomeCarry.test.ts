import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { carryMachineHome } from '../../../../apps/desktop/electron/account-process/account-home-carry'

// A computer that ran its accounts in the window kept their agents in the machine's home; an account's own process
// reads only its own home (account-home-carry.ts @@@account-home-carry).
const A = '2d123626-8215-4fa5-93ee-30b05b666453'
const B = '8967eb6a-0000-4000-8000-000000000000'
const OWNER = 'sessionpage_owner_user_id'
let root: string, machine: string, home: string
const write = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text) }
const agent = (id: string, owner?: string) => ({ name: id, agent_type: 'claude', path: `/w/${id}`, gugu_user_id: id, prompt: '', created_at: 1, cache: owner ? { [OWNER]: owner } : {} })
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
  for (const cache of ['file-store', 'attachments', 'device-reads', 'project-files']) write(path.join(machine, cache, 'blob'), 'cached')
  write(path.join(machine, 'integration-tools', 'dws', 'home', 'sign-in.json'), 'tool sign-in')
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('carrying the machine\'s home into an account\'s', () => {
  it('carries the account\'s agents with their sign-ins and its own data, not another account\'s or the machine\'s', () => {
    const carried = carryMachineHome(machine, home, A)
    expect(carried).toMatchObject({ agents: 2, bytes: expect.any(Number) as number })
    expect(carried!.bytes).toBeGreaterThan(0)
    expect(roster(home).sort()).toEqual(['mine', 'unrecorded'])
    expect(readFileSync(path.join(home, 'runtime-sessions', 'mine.json'), 'utf8')).toBe('{"token":"mine"}')
    expect(existsSync(path.join(home, 'runtime-sessions', 'unrecorded.json'))).toBe(true)
    expect(existsSync(path.join(home, 'runtime-sessions', 'theirs.json'))).toBe(false)
    expect(readFileSync(path.join(home, 'private', 'password-vault', 'v1', A, 'vault.json'), 'utf8')).toBe('mine')
    expect(existsSync(path.join(home, 'private', 'password-vault', 'v1', 'sync', 'state.json'))).toBe(true)
    expect(existsSync(path.join(home, 'private', 'password-vault', 'v1', B))).toBe(false)
    expect(existsSync(path.join(home, 'file-revisions', B))).toBe(false)
    expect(readFileSync(path.join(home, 'platform-access', 'grant.json'), 'utf8')).toBe('access')
    for (const machineOnly of ['agents', 'auth.json', 'device-runtime-owner.json']) expect(existsSync(path.join(home, machineOnly))).toBe(false)
    // Caches are fetched again on demand, and can run to gigabytes: copying them would hold the window up.
    for (const cache of ['file-store', 'attachments', 'device-reads', 'project-files']) expect(existsSync(path.join(home, cache))).toBe(false)
    expect(readFileSync(path.join(home, 'integration-tools', 'dws', 'home', 'sign-in.json'), 'utf8')).toBe('tool sign-in')
    expect(roster(machine).sort()).toEqual(['mine', 'theirs', 'unrecorded'])
  })

  it('gives an unrecorded agent only to the account the machine last ran for', () => {
    const homeB = path.join(root, 'accounts', B, 'home')
    carryMachineHome(machine, homeB, B)
    expect(roster(homeB)).toEqual(['theirs'])
    expect(existsSync(path.join(homeB, 'private', 'password-vault', 'v1', A))).toBe(false)
  })

  it('keeps what the account\'s process wrote, and runs once', () => {
    write(path.join(home, 'agents.json'), JSON.stringify({ agents: [agent('mine', A), agent('new', A)] }))
    write(path.join(home, 'runtime-sessions', 'mine.json'), '{"token":"renewed"}')
    carryMachineHome(machine, home, A)
    expect(roster(home)).toEqual(['mine', 'new', 'unrecorded'])
    expect(readFileSync(path.join(home, 'runtime-sessions', 'mine.json'), 'utf8')).toBe('{"token":"renewed"}')
    write(path.join(machine, 'agents.json'), JSON.stringify({ agents: [agent('later', A)] }))
    expect(carryMachineHome(machine, home, A)).toBeNull()
    expect(roster(home)).toEqual(['mine', 'new', 'unrecorded'])
  })

  it('cut short before its marker, runs again to the same end', () => {
    carryMachineHome(machine, home, A)
    rmSync(path.join(home, '.machine-home-carried'))
    carryMachineHome(machine, home, A)
    expect(roster(home).sort()).toEqual(['mine', 'unrecorded'])
    expect(existsSync(path.join(home, '.machine-home-carried'))).toBe(true)
  })

  it('on a computer whose machine home has nothing, only marks the account\'s home', () => {
    carryMachineHome(path.join(root, 'nowhere'), home, A)
    expect(existsSync(path.join(home, '.machine-home-carried'))).toBe(true)
    expect(existsSync(path.join(home, 'agents.json'))).toBe(false)
  })
})
