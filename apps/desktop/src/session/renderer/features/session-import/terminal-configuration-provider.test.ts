import { beforeEach, expect, it, vi } from 'vitest'
import { pickGroups, pickSignIn, terminalConfigurationProvider } from '@/components/settings/data-import/terminal-configuration-provider'

const calls = vi.hoisted(() => ({ home: vi.fn(), diff: vi.fn(), reimport: vi.fn(), import: vi.fn(), client: vi.fn() }))
vi.mock('@renderer/features/settings/subscriptions/ensure-agent-home', () => ({
  agentHome: { refresh: vi.fn().mockResolvedValue(undefined), peek: (machine: string | null) => calls.home(machine) },
  readAgentHomeDiff: calls.diff,
}))
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async (machine: string | null) => {
  calls.client(machine)
  return { reimportAgentHome: calls.reimport, importAgentHome: calls.import }
} }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))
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

it('offers the first import with the ticked groups, for the person to start and automatic sync to leave', async () => {
  const provider = terminalConfigurationProvider('first-cli', source)
  calls.home.mockReturnValue({ state: 'value', value: { sourceReadable: true, needsImport: true,
    groups: [{ id: 'settings', count: 1 }, { id: 'hooks', count: 2 }, { id: 'mcp', count: 3 }, { id: 'rules', count: 0 }] } })
  // Hooks start unticked; a group with nothing in it is not offered.
  expect(await provider.scan(null)).toEqual({ count: 4, pending: false, manualOnly: true })
  pickGroups(null, 'first-cli', ['hooks', 'mcp'])
  expect(await provider.scan(null)).toEqual({ count: 5, pending: false, manualOnly: true })
  calls.import.mockResolvedValue({ success: true, data: { issues: [] } })
  const result = await provider.capture!().importAll(null, vi.fn(), new AbortController().signal)
  expect(calls.import).toHaveBeenCalledWith({ providerId: 'first-cli', groups: ['hooks', 'mcp'] })
  expect(result.entities).toEqual([
    { id: 'first-cli:hooks', title: 'agentHome.groups.hooks', category: 'configuration' },
    { id: 'first-cli:mcp', title: 'agentHome.groups.mcp', category: 'configuration' },
  ])
  expect(calls.diff).not.toHaveBeenCalled()
})

it('references the sign-in on the first import of a CLI that declares one, unless the person unticked it', async () => {
  const provider = terminalConfigurationProvider('sign-cli', source)
  const home = (offersSignIn: boolean) => ({ state: 'value', value: { sourceReadable: true, needsImport: true, offersSignIn, groups: [{ id: 'settings', count: 1 }] } })
  calls.import.mockResolvedValue({ success: true, data: { issues: [] } })
  calls.home.mockReturnValue(home(true))
  await provider.scan(null)
  await provider.capture!().importAll(null, vi.fn(), new AbortController().signal)
  expect(calls.import).toHaveBeenLastCalledWith({ providerId: 'sign-cli', groups: ['settings'], signIn: true })
  pickSignIn(null, 'sign-cli', false)
  await provider.scan(null)
  await provider.capture!().importAll(null, vi.fn(), new AbortController().signal)
  expect(calls.import).toHaveBeenLastCalledWith({ providerId: 'sign-cli', groups: ['settings'], signIn: false })
  calls.home.mockReturnValue(home(false))
  await provider.scan(null)
  await provider.capture!().importAll(null, vi.fn(), new AbortController().signal)
  expect(calls.import).toHaveBeenLastCalledWith({ providerId: 'sign-cli', groups: ['settings'] })
})

it('counts a ticked Sign-in as one item, so Sign-in alone is an import', async () => {
  const provider = terminalConfigurationProvider('sign-only', source)
  calls.home.mockReturnValue({ state: 'value', value: { sourceReadable: true, needsImport: true, offersSignIn: true, groups: [{ id: 'rules', count: 2 }] } })
  pickGroups(null, 'sign-only', [])
  expect(await provider.scan(null)).toEqual({ count: 1, pending: false, manualOnly: true })
  calls.import.mockResolvedValue({ success: true, data: { issues: [] } })
  const result = await provider.capture!().importAll(null, vi.fn(), new AbortController().signal)
  expect(calls.import).toHaveBeenCalledWith({ providerId: 'sign-only', groups: [], signIn: true })
  expect(result.entities).toEqual([{ id: 'sign-only:sign-in', title: 'agentHome.signIn', category: 'configuration' }])
  pickSignIn(null, 'sign-only', false)
  expect(await provider.scan(null)).toEqual({ count: 0, pending: false, manualOnly: true })
  // A terminal with nothing in its groups still has its row while it can bring the sign-in.
  calls.home.mockReturnValue({ state: 'value', value: { sourceReadable: true, needsImport: true, offersSignIn: true, groups: [] } })
  expect(await provider.scan(null)).toEqual({ count: 0, pending: false, manualOnly: true })
})

it('reads and imports on the machine it is asked about; ticks on one machine stay there', async () => {
  const provider = terminalConfigurationProvider('remote-cli', source)
  calls.home.mockReturnValue({ state: 'value', value: { sourceReadable: true, needsImport: true,
    groups: [{ id: 'settings', count: 1 }, { id: 'hooks', count: 2 }] } })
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
  calls.home.mockReturnValue({ state: 'value', value: { sourceReadable: true, needsImport: true, groups: [] } })
  expect(await provider.scan(null)).toBeNull()
  calls.home.mockReturnValue({ state: 'value', value: { sourceReadable: false, needsImport: false, groups: [] } })
  expect(await provider.scan(null)).toBeNull()
  expect(calls.diff).not.toHaveBeenCalled()
  calls.home.mockReturnValue({ state: 'error', error: new Error('read failed') })
  await expect(provider.scan(null)).rejects.toThrow('read failed')
})
