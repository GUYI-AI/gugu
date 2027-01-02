import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { giveOwnClaudeHome } from '../../../../apps/desktop/electron/account-process/claude-home'

vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, readdirSync: vi.fn(fs.readdirSync) }
})

let root: string, machine: string
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'claude-home-')); machine = path.join(root, 'machine') })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const start = (account: string) => {
  const env: NodeJS.ProcessEnv = { GUGU_MACHINE_HOME: machine, GUGU_HOME: path.join(root, account) }
  giveOwnClaudeHome(env, account)
  return env.GUGU_CLAUDE_HOME
}
const record = () => path.join(machine, 'agent-homes', 'claude', 'live-account.json')
const claudeRoot = (home: string) => path.join(home, 'agent-homes', 'claude', '.claude')

it('leaves the machine root to the account whose sign-in it holds, and gives another its own over the same conversations', () => {
  mkdirSync(path.join(claudeRoot(machine), 'projects', 'repo'), { recursive: true })
  writeFileSync(path.join(claudeRoot(machine), 'projects', 'repo', 'session.jsonl'), 'earlier')
  mkdirSync(path.dirname(record()), { recursive: true })
  writeFileSync(record(), JSON.stringify({ account: 'ann' }))
  expect(start('ann')).toBeUndefined()
  expect(start('bob')).toBe(path.join(root, 'bob'))
  // Started again, the link is there already.
  expect(start('bob')).toBe(path.join(root, 'bob'))
  expect(readFileSync(path.join(claudeRoot(path.join(root, 'bob')), 'projects', 'repo', 'session.jsonl'), 'utf8')).toBe('earlier')
})

it('records the first account to start where none owns the machine root', () => {
  expect(start('ann')).toBeUndefined()
  expect(JSON.parse(readFileSync(record(), 'utf8'))).toEqual({ account: 'ann' })
  expect(start('bob')).toBe(path.join(root, 'bob'))
})

it('gives the machine root to one of two accounts that both found it empty', () => {
  mkdirSync(path.dirname(record()), { recursive: true })
  let bob: string | undefined = 'not started'
  // Bob starts after Ann has found the root empty and before Ann records an owner.
  vi.mocked(readdirSync).mockImplementationOnce(() => { bob = start('bob'); return [] })
  expect(start('ann')).toBe(path.join(root, 'ann'))
  expect(bob).toBeUndefined()
  expect(JSON.parse(readFileSync(record(), 'utf8'))).toEqual({ account: 'bob' })
})

it('gives nobody an older root whose owner was not recorded, and leaves it as it is', () => {
  const credentials = path.join(claudeRoot(machine), '.credentials.json')
  mkdirSync(claudeRoot(machine), { recursive: true })
  writeFileSync(credentials, 'someone')
  expect(start('bob')).toBe(path.join(root, 'bob'))
  mkdirSync(path.dirname(record()), { recursive: true })
  writeFileSync(record(), JSON.stringify({ lastAccount: '' }))
  expect(start('ann')).toBe(path.join(root, 'ann'))
  expect(readFileSync(credentials, 'utf8')).toBe('someone')
  expect(JSON.parse(readFileSync(record(), 'utf8'))).toEqual({ lastAccount: '' })
})

it('still starts the account where its Claude folder cannot be set up, outside the shared root, and says why', () => {
  mkdirSync(path.dirname(record()), { recursive: true })
  writeFileSync(record(), '{"account":"an')
  const truncated: NodeJS.ProcessEnv = { GUGU_MACHINE_HOME: machine, GUGU_HOME: path.join(root, 'bob') }
  giveOwnClaudeHome(truncated, 'bob')
  expect(truncated.GUGU_CLAUDE_HOME).toBe(path.join(root, 'bob'))
  expect(truncated.GUGU_CLAUDE_HOME_ERROR).toContain(record())

  writeFileSync(record(), JSON.stringify({ account: 'ann' }))
  // A file where the shared history folder belongs.
  mkdirSync(claudeRoot(machine), { recursive: true })
  writeFileSync(path.join(claudeRoot(machine), 'projects'), '')
  const blocked: NodeJS.ProcessEnv = { GUGU_MACHINE_HOME: machine, GUGU_HOME: path.join(root, 'bob') }
  giveOwnClaudeHome(blocked, 'bob')
  expect(blocked.GUGU_CLAUDE_HOME).toBe(path.join(root, 'bob'))
  expect(blocked.GUGU_CLAUDE_HOME_ERROR).toBeTruthy()
})

it('takes the owner a computer recorded only as the last account', () => {
  mkdirSync(path.dirname(record()), { recursive: true })
  writeFileSync(record(), JSON.stringify({ account: '', lastAccount: 'ann' }))
  expect(start('bob')).toBe(path.join(root, 'bob'))
  expect(start('ann')).toBeUndefined()
})
