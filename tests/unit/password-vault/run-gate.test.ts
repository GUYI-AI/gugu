import { beforeEach, describe, expect, it, vi } from 'vitest'
import { passwordRunRefusal } from '../../../apps/desktop/electron/sessionpage/password-run-gate'

const state = vi.hoisted(() => ({ row: undefined as unknown, sandbox: false, sandboxRead: [] as { env: NodeJS.ProcessEnv; cwd: string }[] }))
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ get: () => state.row }) }) }) } }))
vi.mock('@main/core/projects/utils', () => ({ persistedWorkspacePath: () => '/work/project' }))
vi.mock('@main/core/agents/agent-run-context', () => ({
  resolveLocalAgentRunContext: async () => ({ env: { HOME: '/home/person' }, configRootEnv: { CLAUDE_CONFIG_DIR: '/home/person/.claude-work' }, pinnedEnv: {} }),
}))
vi.mock('@main/core/agents/claude-sandbox-setting', () => ({
  claudeSandboxEnabled: async (env: NodeJS.ProcessEnv, cwd: string) => { state.sandboxRead.push({ env, cwd }); return state.sandbox },
}))

const row = (provider: string, config: Record<string, unknown>) => ({ id: 's', provider, archivedAt: null, workspaceId: 'w', config: { type: 'acp', ...config } })

describe('which sessions may use password_run', () => {
  beforeEach(() => { state.sandbox = false; state.sandboxRead.length = 0 })

  it('admits a session in Full access', async () => {
    state.row = row('codex', { permissionMode: 'full-access' })
    await expect(passwordRunRefusal('s')).resolves.toBeNull()
  })
  it.each(['codex', 'opencode', 'kilocode', 'mimocode', 'dsh'])('admits a Full access %s session, whose sandbox state is known', async (provider) => {
    state.row = row(provider, { permissionMode: 'full-access' })
    await expect(passwordRunRefusal('s')).resolves.toBeNull()
    expect(state.sandboxRead).toHaveLength(0)
  })
  it.each(['qwen', 'grok', 'copilot', 'gemini'])('refuses a Full access %s session, whose sandbox Gugu cannot read', async (provider) => {
    state.row = row(provider, { permissionMode: 'full-access' })
    await expect(passwordRunRefusal('s')).resolves.toContain(`not available in ${provider} sessions`)
  })
  it.each(['read-only', 'edit', 'ai-review'])('refuses a session in %s', async (permissionMode) => {
    state.row = row('codex', { permissionMode })
    await expect(passwordRunRefusal('s')).resolves.toContain(`this one is in ${permissionMode}`)
  })
  it('refuses a Full access session while it plans', async () => {
    state.row = row('claude', { permissionMode: 'full-access', planMode: true })
    await expect(passwordRunRefusal('s')).resolves.toContain('this one is in plan')
  })
  it('refuses a Claude session whose own sandbox is on, read with its config folder and project folder', async () => {
    state.row = row('claude', { permissionMode: 'full-access' })
    await expect(passwordRunRefusal('s')).resolves.toBeNull()
    state.sandbox = true
    await expect(passwordRunRefusal('s')).resolves.toContain('sandbox is on')
    expect(state.sandboxRead.at(-1)).toMatchObject({ cwd: '/work/project', env: { HOME: '/home/person', CLAUDE_CONFIG_DIR: '/home/person/.claude-work' } })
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
