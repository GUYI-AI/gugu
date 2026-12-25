import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GUGU_MCP_STDIO_RELAY_ENTRY_ENV, pluginRegistry } from '@gugu/session-plugins/agents'
import type { SessionCapabilityBundle } from '@gugu/session-core/agents/plugins'
import { afterEach, expect, it, vi } from 'vitest'
import { applySessionMaterialization } from './session-materialization'

let root = ''
afterEach(() => { vi.unstubAllEnvs(); if (root) rmSync(root, { recursive: true, force: true }) })

it('Antigravity: a relay entry no session of this run was given leaves the shared config; the rest stays', async () => {
  root = mkdtempSync(join(tmpdir(), 'gugu-agy-mcp-'))
  vi.stubEnv(GUGU_MCP_STDIO_RELAY_ENTRY_ENV, '/now/runtime/gugu-mcp-stdio-relay.mjs')
  const guguHome = join(root, 'gugu-home')
  const managed = join(guguHome, 'agent-homes', 'antigravity', '.gemini')
  const file = join(managed, 'config', 'mcp_config.json')
  mkdirSync(join(managed, 'config'), { recursive: true })
  const mine = { command: 'node', args: ['/home/me/server.mjs'] }
  writeFileSync(file, JSON.stringify({ mcpServers: {
    mine,
    // Written by an older version, installed elsewhere, when the Computer Use App had tools of its own.
    'computer-use-gugu': { command: 'C:\\old\\Gugu.exe', args: ['C:\\old\\runtime\\gugu-mcp-stdio-relay.mjs', 'computer-use-gugu'] },
  } }))

  const start = async (...apps: string[]) => {
    const materialization = pluginRegistry.get('antigravity')!.behavior.sessionBundle!.materialize(
      { surface: 'acp', lifecycle: 'fresh', cwd: root },
      {
        mcpServers: ['gugu', ...apps].map((name) => ({ name, transport: 'http', url: 'http://127.0.0.1:1/mcp', owner: name === 'gugu' ? 'gugu' : 'integration' })),
        env: { GUGU_HOME: guguHome, GEMINI_HOME: managed }, model: null, autonomy: null, promptBlocks: {}, packages: [],
      } as unknown as SessionCapabilityBundle,
    )
    await applySessionMaterialization({ cwd: root, guguHome, materialization })
    return Object.keys(JSON.parse(readFileSync(file, 'utf8')).mcpServers).sort()
  }
  expect(await start('workspace')).toEqual(['gugu-mcp', 'mine', 'workspace-gugu'])
  // A session without that App starts beside the first one, which may still read its entry.
  expect(await start()).toEqual(['gugu-mcp', 'mine', 'workspace-gugu'])
  expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers.mine).toEqual(mine)
})
