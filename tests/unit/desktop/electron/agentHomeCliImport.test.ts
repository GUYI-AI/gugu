import { expect, it, vi } from 'vitest'
import { reimportTerminalAgentHome } from '../../../../apps/desktop/electron/session/main/core/agents/agent-home-cli-import'

const calls = vi.hoisted(() => ({ diff: vi.fn(), reimport: vi.fn() }))
vi.mock('@gugu/session-core/agents/plugins/helpers', () => ({
  readAgentHomeMarker: async () => ({ groups: ['settings', 'plugins'] }), diffAgentHome: calls.diff, reimportAgentHome: calls.reimport,
}))

const home = { providerId: 'claude' } as Parameters<typeof reimportTerminalAgentHome>[0]
const entry = (id: string, group: string, state: string) => ({ id, group, state, revision: `r-${id}` })

it('imports the rest when only a plugin differs on both sides, and stops for any other difference', async () => {
  calls.reimport.mockResolvedValue({ imported: 1, issues: [] })
  calls.diff.mockResolvedValue({ entries: [entry('tool@market', 'plugins', 'bothChanged'), entry('settings.json', 'settings', 'userChanged')] })
  expect(await reimportTerminalAgentHome(home, ['settings', 'plugins'])).toMatchObject({ result: { imported: 1 } })
  expect(calls.reimport).toHaveBeenCalledWith(home, new Set(['settings.json']), new Map([['settings.json', 'r-settings.json']]))

  calls.diff.mockResolvedValue({ entries: [entry('settings.json', 'settings', 'bothChanged')] })
  expect(await reimportTerminalAgentHome(home, ['settings'])).toMatchObject({ error: { code: 'agent_home_conflict' } })
  expect(calls.reimport).toHaveBeenCalledTimes(1)
})
