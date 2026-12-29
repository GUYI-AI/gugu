import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listUserExposedPlugins } from '@gugu/session-plugins/agents'
import { getPlugin } from '../../../apps/desktop/electron/session/main/core/agents/plugin-registry'
import { HostLocaleStore, installHostLocaleStore } from '../../../apps/desktop/electron/host-locale-store'
import { passwordRunRefusal } from '../../../apps/desktop/electron/sessionpage/password-run-gate'
import { hostCatalog } from '../../../apps/desktop/shared/host-localization'
import { PERMISSION_TIER_LABEL_KEYS } from '../../../apps/desktop/src/session/renderer/features/sessions/acp/permission-mode-options'
import { enUSSessionWorkflowMessages, zhCNSessionWorkflowMessages } from '../../../apps/desktop/src/session/renderer/localization/messages-session-workflows'

const state = vi.hoisted(() => ({ row: undefined as unknown, engineMode: null as string | null }))
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ get: () => state.row }) }) }) } }))
vi.mock('@main/core/session-timeline/live-options', () => ({ readSessionOptions: async () => ({ mode: state.engineMode ? { selected: state.engineMode, available: [] } : null }) }))
vi.mock('@main/core/sessions/record-live-session-setting', () => ({ permissionModeForProviderMode: (_provider: string, id: string) => ({ ':danger-full-access': 'full-access', ':read-only': 'read-only' } as Record<string, string>)[id] ?? null }))

const row = (provider: string, config: Record<string, unknown>) => ({ id: 's', provider, archivedAt: null, workspaceId: 'w', config: { type: 'acp', ...config } })

describe('which sessions may use password_run', () => {
  beforeEach(() => { state.engineMode = null; installHostLocaleStore(new HostLocaleStore(() => ['zh-CN'])) })

  it.each([['zh-CN', zhCNSessionWorkflowMessages], ['en-US', enUSSessionWorkflowMessages]] as const)('names each tier as the interface does in %s', (locale, messages) => {
    // `own` is no tier of any menu; it only names what an older session still records.
    const { own: _own, ...names } = hostCatalog(locale).sessionHost.permissionTier
    expect(names).toEqual(Object.fromEntries(Object.entries(PERMISSION_TIER_LABEL_KEYS).map(([tier, key]) => [tier, messages[key]])))
  })

  it.each(listUserExposedPlugins().map(plugin => plugin.metadata.id))('admits a Full access %s session', async (provider) => {
    state.row = row(provider, { permissionMode: 'full-access' })
    await expect(passwordRunRefusal('s')).resolves.toBeNull()
  })
  it.each([['read-only', '每次询问'], ['edit', '自动接受编辑'], ['ai-review', '替我批准']])('refuses a session in %s', async (permissionMode, shown) => {
    state.row = row('codex', { permissionMode })
    await expect(passwordRunRefusal('s')).resolves.toBe(`password_run is only for sessions in “完全访问”, and this one is in “${shown}”.`)
  })
  it('names the Agent whose own settings a session follows', async () => {
    state.row = row('hermes', { permissionMode: 'own' })
    await expect(passwordRunRefusal('s')).resolves.toContain(`this one is in “用 ${getPlugin('hermes').metadata.name} 自己的设置”`)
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
    await expect(passwordRunRefusal('s')).resolves.toContain('the engine runs this one in “每次询问”')
  })
  it('refuses a Full access session while it plans', async () => {
    state.row = row('claude', { permissionMode: 'full-access', planMode: true })
    await expect(passwordRunRefusal('s')).resolves.toContain('this one is in “规划”')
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
