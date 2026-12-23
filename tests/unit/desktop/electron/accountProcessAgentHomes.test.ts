import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentHomesHome, agentHomeSegments } from '@gugu/session-core/agents/plugins'
import { pluginRegistry } from '@gugu/session-plugins/agents'
import { guguHomeEnv } from '../../../../apps/desktop/electron/acp-engine-utils'
import { applySessionMaterialization } from '../../../../apps/desktop/electron/session-materialization'

// An account's process has its own home and uses the machine's agent-homes (config-root.ts @@@agent-homes-shared).
let root: string, machine: string, account: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'account-agent-homes-'))
  machine = join(root, 'machine'); account = join(root, 'accounts', 'a', 'home')
  await mkdir(account, { recursive: true })
  vi.stubEnv('GUGU_HOME', account)
  vi.stubEnv('GUGU_MACHINE_HOME', machine)
  // Antigravity reaches an HTTP server through Gugu's stdio relay; the host names its entry.
  vi.stubEnv('GUGU_MCP_STDIO_RELAY_ENTRY', join(root, 'relay.mjs'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('is the machine\'s home in an account\'s process, and the process\'s own anywhere else', () => {
  expect(agentHomesHome(process.env)).toBe(machine)
  expect(agentHomesHome({ GUGU_HOME: account })).toBe(account)
  expect(agentHomesHome({})).toBe('')
})

it.each([['kimi', '.kimi-code', 'mcp.json'], ['antigravity', '.gemini', 'config/mcp_config.json']])('writes %s\'s session files where the harness reads them, not in the account\'s home', async (provider, userPath, file) => {
  const adapter = pluginRegistry.get(provider)!.behavior.sessionBundle!
  const materialization = adapter.materialize({ surface: 'tui', lifecycle: 'fresh', cwd: root }, {
    mcpServers: [{ transport: 'http', name: 'fixture', url: 'http://127.0.0.1:1/mcp', owner: 'user' } as never],
    env: guguHomeEnv(process.env), promptBlocks: {}, autonomy: null, packages: [], model: null,
  })
  await applySessionMaterialization({ cwd: root, guguHome: account, materialization })
  const written = await readFile(join(machine, ...agentHomeSegments(provider, userPath), file), 'utf8')
  expect(written).toContain('fixture')
  expect(existsSync(join(account, 'agent-homes'))).toBe(false)
})

it('still refuses a session file outside both homes', async () => {
  const path = join(machine, 'runtime-sessions', 'x.json')
  await expect(applySessionMaterialization({ cwd: root, guguHome: account, materialization: { artifacts: [{ path, content: 'x', mode: 0o600 }] } }))
    .rejects.toThrow('path escapes')
})
