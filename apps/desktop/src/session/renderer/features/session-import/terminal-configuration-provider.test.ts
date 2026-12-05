import { beforeEach, expect, it, vi } from 'vitest'
import { terminalConfigurationProvider } from '@/components/settings/data-import/terminal-configuration-provider'

const calls = vi.hoisted(() => ({ home: vi.fn(), diff: vi.fn(), reimport: vi.fn() }))
vi.mock('@renderer/features/settings/subscriptions/ensure-agent-home', () => ({
  agentHome: { refresh: vi.fn().mockResolvedValue(undefined), peek: () => calls.home() },
  readAgentHomeDiff: calls.diff,
}))
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async () => ({ reimportAgentHome: calls.reimport }) }))
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ errorText: (error: { message: string }) => error.message }))

const source = { id: 'claude-code', label: 'Claude Code', iconId: 'claude' }
const imported = (groups: string[]) => ({ state: 'value', value: { sourceReadable: true, needsImport: false,
  groups: ['settings', 'hooks', 'rules', 'skills'].map(id => ({ id, count: 1, imported: groups.includes(id) })) } })
const entry = (id: string, group: string, state: string) => ({ id, path: id, group, state, revision: `r-${id}` })
beforeEach(() => { vi.clearAllMocks() })

it('follows only what changed in the terminal alone, in the groups the person took in', async () => {
  calls.home.mockReturnValue(imported(['settings', 'rules', 'skills']))
  calls.diff.mockResolvedValue({ issues: [], entries: [
    entry('skills/new/SKILL.md', 'skills', 'userAdded'), entry('CLAUDE.md', 'rules', 'userChanged'),
    entry('skills/both/SKILL.md', 'skills', 'bothChanged'), entry('skills/gone/SKILL.md', 'skills', 'userDeleted'),
    entry('settings.json#hooks', 'hooks', 'userAdded'), entry('settings.json', 'settings', 'unchanged'),
  ] })
  const provider = terminalConfigurationProvider('claude', source)
  expect(provider).toMatchObject({ id: 'claude:configuration', sourceId: 'claude-code', category: 'configuration', supportsAutomaticSync: true })
  expect(await provider.scan(null)).toEqual({ count: 2, pending: false })
  calls.reimport.mockResolvedValue({ success: true, data: { imported: 1, issues: [{ path: 'CLAUDE.md', reason: 'sourceChanged' }] } })
  const result = await provider.capture!().importAll(null, vi.fn(), new AbortController().signal)
  expect(calls.reimport).toHaveBeenCalledWith({ providerId: 'claude', decisions: [
    { id: 'skills/new/SKILL.md', revision: 'r-skills/new/SKILL.md' }, { id: 'CLAUDE.md', revision: 'r-CLAUDE.md' }] })
  expect(result.details).toEqual([
    { id: 'skills/new/SKILL.md', title: 'skills/new/SKILL.md', category: 'configuration', status: 'imported' },
    { id: 'CLAUDE.md', title: 'CLAUDE.md', category: 'configuration', status: 'failed', reason: 'sourceChanged' },
  ])
  expect(result.failed).toBe(1)
})

it('leaves the first import, another machine and an unreadable source to the terminal configuration group', async () => {
  const provider = terminalConfigurationProvider('codex', source)
  calls.home.mockReturnValue({ state: 'value', value: { sourceReadable: true, needsImport: true, groups: [] } })
  expect(await provider.scan(null)).toBeNull()
  calls.home.mockReturnValue({ state: 'value', value: { sourceReadable: false, needsImport: false, groups: [] } })
  expect(await provider.scan(null)).toBeNull()
  expect(await provider.scan('another-machine')).toBeNull()
  expect(calls.diff).not.toHaveBeenCalled()
  calls.home.mockReturnValue({ state: 'error', error: new Error('read failed') })
  await expect(provider.scan(null)).rejects.toThrow('read failed')
})
