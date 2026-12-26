import { beforeEach, expect, it, vi } from 'vitest'
import { followRendererSession } from '@/lib/replica'
import { pickGroups, terminalConfigurationProvider } from '@/components/settings/data-import/terminal-configuration-provider'

const calls = vi.hoisted(() => ({ home: vi.fn(), diff: vi.fn(), reimport: vi.fn(), import: vi.fn(), client: vi.fn() }))
// The home is read through the real store, with no surface showing it (as automatic sync does); only the host is fake.
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async (machine: string | null) => {
  calls.client(machine)
  return {
    scanAgentHomes: async () => {
      const home = calls.home(machine)
      return home instanceof Error ? { success: false, error: { message: home.message } } : { success: true, data: [home] }
    },
    diffAgentHome: async () => ({ success: true, data: await calls.diff() }),
    reimportAgentHome: calls.reimport, importAgentHome: calls.import,
  }
} }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ errorText: (error: { message: string }) => error.message }))

const source = { id: 'claude-code', label: 'Claude Code', iconId: 'claude' }
const imported = (groups: string[]) => ({ sourceReadable: true, needsImport: false,
  groups: ['settings', 'hooks', 'rules', 'skills', 'plugins'].map(id => ({ id, count: 1, imported: groups.includes(id) })) })
const entry = (id: string, group: string, state: string) => ({ id, path: id, group, state, revision: `r-${id}` })
beforeEach(() => { vi.clearAllMocks(); followRendererSession('SIGNED_IN', 'me') })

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

it('counts a plugin the sides never agreed on neither as new nor as one to settle', async () => {
  calls.home.mockReturnValue(imported(['plugins']))
  calls.diff.mockResolvedValue({ issues: [], entries: [
    { ...entry('left@market', 'plugins', 'bothChanged'), notAgreed: true }, entry('both@market', 'plugins', 'bothChanged'),
  ] })
  const reading = await terminalConfigurationProvider('claude', source).scan(null)
  expect(reading).toMatchObject({ count: 0, asks: [{ id: 'both@market', reason: 'both-changed' }] })
  expect(reading!.asks).toHaveLength(1)
})

it('asks about no plugin while Plugins has not been taken in', async () => {
  calls.home.mockReturnValue(imported(['settings']))
  calls.diff.mockResolvedValue({ issues: [], entries: [entry('both@market', 'plugins', 'bothChanged')] })
  expect(await terminalConfigurationProvider('claude', source).scan(null)).toEqual({ count: 0, pending: false })
})

it('offers the first import with the ticked groups, for the person to start and automatic sync to leave', async () => {
  const provider = terminalConfigurationProvider('first-cli', source)
  calls.home.mockReturnValue({ sourceReadable: true, needsImport: true,
    groups: [{ id: 'settings', count: 1 }, { id: 'hooks', count: 2 }, { id: 'mcp', count: 3 }, { id: 'rules', count: 0 }] })
  // Hooks start unticked; a group with nothing in it is not offered.
  expect(await provider.scan(null)).toEqual({ count: 4, pending: false, manualOnly: true })
  pickGroups(null, 'first-cli', ['hooks', 'mcp'])
  expect(await provider.scan(null)).toEqual({ count: 5, pending: false, manualOnly: true })
  calls.import.mockResolvedValue({ success: true, data: { issues: [{ path: 'settings.json', reason: 'kept' }] } })
  const result = await provider.capture!().importAll(null, vi.fn(), new AbortController().signal)
  expect(calls.import).toHaveBeenCalledWith({ providerId: 'first-cli', groups: ['hooks', 'mcp'] })
  // A file already changed in Gugu was left as it is: it counts as already there, with why.
  expect(result.details).toContainEqual({ id: 'first-cli:settings.json', title: 'settings.json', category: 'configuration', status: 'existing', reason: 'agentHome.issue.kept' })
  expect(result.existing).toBe(1)
  expect(result.entities).toEqual([
    { id: 'first-cli:hooks', title: 'agentHome.groups.hooks', category: 'configuration' },
    { id: 'first-cli:mcp', title: 'agentHome.groups.mcp', category: 'configuration' },
  ])
  expect(calls.diff).not.toHaveBeenCalled()
})

it('reads and imports on the machine it is asked about; ticks on one machine stay there', async () => {
  const provider = terminalConfigurationProvider('remote-cli', source)
  calls.home.mockReturnValue({ sourceReadable: true, needsImport: true,
    groups: [{ id: 'settings', count: 1 }, { id: 'hooks', count: 2 }] })
  pickGroups('machine-a', 'remote-cli', ['settings', 'hooks'])
  expect(await provider.scan('machine-a')).toEqual({ count: 3, pending: false, manualOnly: true })
  expect(await provider.scan(null)).toEqual({ count: 1, pending: false, manualOnly: true })
  expect(calls.home.mock.calls).toEqual([['machine-a'], [null]])
  calls.import.mockResolvedValue({ success: true, data: { issues: [] } })
  await provider.capture!().importAll('machine-a', vi.fn(), new AbortController().signal)
  expect(calls.client).toHaveBeenCalledWith('machine-a')
  expect(calls.import).toHaveBeenCalledWith({ providerId: 'remote-cli', groups: ['settings', 'hooks'] })
})

it('has no row for an unreadable source or a terminal with nothing to take in', async () => {
  const provider = terminalConfigurationProvider('codex', source)
  calls.home.mockReturnValue({ sourceReadable: true, needsImport: true, groups: [] })
  expect(await provider.scan(null)).toBeNull()
  calls.home.mockReturnValue({ sourceReadable: false, needsImport: false, groups: [] })
  expect(await provider.scan(null)).toBeNull()
  expect(calls.diff).not.toHaveBeenCalled()
  calls.home.mockReturnValue(new Error('read failed'))
  await expect(provider.scan(null)).rejects.toThrow('read failed')
})
