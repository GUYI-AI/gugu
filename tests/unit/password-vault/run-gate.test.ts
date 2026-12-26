import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listUserExposedPlugins } from '@gugu/session-plugins/agents'
import { passwordRunRefusal } from '../../../apps/desktop/electron/sessionpage/password-run-gate'

const state = vi.hoisted(() => ({ row: undefined as unknown, engineMode: null as string | null }))
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ get: () => state.row }) }) }) } }))
vi.mock('@main/core/session-timeline/live-options', () => ({ readSessionOptions: async () => ({ mode: state.engineMode ? { selected: state.engineMode, available: [] } : null }) }))
vi.mock('@main/core/sessions/record-live-session-setting', () => ({ permissionModeForProviderMode: (_provider: string, id: string) => ({ ':danger-full-access': 'full-access', ':read-only': 'read-only' } as Record<string, string>)[id] ?? null }))

const row = (provider: string, config: Record<string, unknown>) => ({ id: 's', provider, archivedAt: null, workspaceId: 'w', config: { type: 'acp', ...config } })

describe('which sessions may use password_run', () => {
  beforeEach(() => { state.engineMode = null })

  it.each(listUserExposedPlugins().map(plugin => plugin.metadata.id))('admits a Full access %s session', async (provider) => {
    state.row = row(provider, { permissionMode: 'full-access' })
    await expect(passwordRunRefusal('s')).resolves.toBeNull()
  })
  it.each(['read-only', 'edit', 'ai-review'])('refuses a session in %s', async (permissionMode) => {
    state.row = row('codex', { permissionMode })
    await expect(passwordRunRefusal('s')).resolves.toContain(`this one is in ${permissionMode}`)
  })
  it('refuses a terminal session, whose result could not reach the Agent', async () => {
    state.row = { ...row('codex', { permissionMode: 'full-access' }), config: { type: 'pty', permissionMode: 'full-access' } }
    await expect(passwordRunRefusal('s')).resolves.toContain('only for chat sessions')
  })
  it('refuses a session the engine runs in a stricter mode than the one recorded', async () => {
    state.row = row('codex', { permissionMode: 'full-access' })
    state.engineMode = ':danger-full-access'
    await expect(passwordRunRefusal('s')).resolves.toBeNull()
    state.engineMode = ':read-only'
    await expect(passwordRunRefusal('s')).resolves.toContain('the engine runs this one in read-only')
  })
  it('refuses a Full access session while it plans', async () => {
    state.row = row('claude', { permissionMode: 'full-access', planMode: true })
    await expect(passwordRunRefusal('s')).resolves.toContain('this one is in plan')
  })
  it('fails loudly on a session with no tier recorded', async () => {
    state.row = row('codex', {})
    await expect(passwordRunRefusal('s')).rejects.toThrow('no permission tier')
  })
  it('refuses a session that is gone', async () => {
    state.row = undefined
    await expect(passwordRunRefusal('s')).resolves.toContain('no longer exists')
  })
})
