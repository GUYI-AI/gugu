import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { giveOwnClaudeHome } from '../../../../apps/desktop/electron/account-process/claude-home'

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

it('takes the owner a computer recorded only as the last account', () => {
  mkdirSync(path.dirname(record()), { recursive: true })
  writeFileSync(record(), JSON.stringify({ account: '', lastAccount: 'ann' }))
  expect(start('bob')).toBe(path.join(root, 'bob'))
  expect(start('ann')).toBeUndefined()
})
