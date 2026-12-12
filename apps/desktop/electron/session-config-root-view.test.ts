import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pluginRegistry, PI_GUGU_CAPABILITY_PACKAGE } from '@gugu/session-plugins/agents'
import type { SessionCapabilityBundle } from '@gugu/session-core/agents/plugins'
import { afterEach, expect, it } from 'vitest'
import { applySessionMaterialization } from './session-materialization'

// Two sessions of one harness start together: each must read its own model, while history stays shared
// (`sessionConfigRootView` in session-plugins). Both are materialized and applied at the same time, as an app restart does.
let root = ''
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })

function bundle(guguHome: string, n: number, dialect: string): SessionCapabilityBundle {
  const auth = 'GUGU_SESSION_MCP_AUTH_GUGU'
  return {
    mcpServers: [{ name: 'gugu', url: `http://127.0.0.1:44100/mcp/slot-${n}`, authorizationEnv: auth, owner: 'gugu' }],
    env: { GUGU_HOME: guguHome, [auth]: `Bearer token-${n}` },
    model: {
      dialect, model: `model-${n}`, contextWindow: 200_000,
      platformProvider: { baseUrl: 'https://gateway.invalid/v1', apiKey: `ticket-${n}` },
      platformModels: [1, 2].map((m) => ({ id: `model-${m}`, displayName: `model ${m}`, contextWindow: 200_000 })),
    },
    autonomy: null,
    promptBlocks: {},
    packages: [PI_GUGU_CAPABILITY_PACKAGE],
  } as unknown as SessionCapabilityBundle
}

async function startTogether(providerId: string, surface: 'tui' | 'acp', dialect: string, homeEnv: string) {
  root = mkdtempSync(join(tmpdir(), 'gugu-config-view-'))
  const guguHome = join(root, 'gugu-home')
  const cwd = join(root, 'repo')
  mkdirSync(cwd, { recursive: true })
  const materialize = pluginRegistry.get(providerId)!.behavior.sessionBundle!.materialize
  const sessions = [1, 2].map((n) => materialize({ surface, lifecycle: 'fresh', cwd }, bundle(guguHome, n, dialect)))
  await Promise.all(sessions.map((materialization) => applySessionMaterialization({ cwd, guguHome, materialization })))
  return sessions.map((s) => s.env[homeEnv]!)
}

it('Pi: two chat sessions started together each start on their own model, history shared', async () => {
  const [a, b] = await startTogether('pi', 'acp', 'pi-models-json', 'PI_CODING_AGENT_DIR')
  expect(a).not.toBe(b)
  expect(JSON.parse(readFileSync(join(a, 'settings.json'), 'utf8')).defaultModel).toBe('model-1')
  expect(JSON.parse(readFileSync(join(b, 'settings.json'), 'utf8')).defaultModel).toBe('model-2')
  // Gugu's event module is written once into the shared root and reached through the link.
  expect(existsSync(join(a, 'extensions', 'emdash-hook.ts'))).toBe(true)
  writeFileSync(join(a, 'sessions', 'probe'), 'x')
  expect(existsSync(join(b, 'sessions', 'probe'))).toBe(true)
})
