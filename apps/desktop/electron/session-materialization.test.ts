import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GUGU_MCP_STDIO_RELAY_ENTRY_ENV, pluginRegistry } from '@gugu/session-plugins/agents'
import type { SessionCapabilityBundle } from '@gugu/session-core/agents/plugins'
import { afterEach, expect, it, vi } from 'vitest'
import { applySessionMaterialization } from './session-materialization'

let root = ''
afterEach(() => { vi.unstubAllEnvs(); if (root) rmSync(root, { recursive: true, force: true }) })

it('Antigravity: relay entries left for Apps that now go through `js` leave the shared config; the rest stays', async () => {
  root = mkdtempSync(join(tmpdir(), 'gugu-agy-mcp-'))
  vi.stubEnv(GUGU_MCP_STDIO_RELAY_ENTRY_ENV, '/now/runtime/gugu-mcp-stdio-relay.mjs')
  const guguHome = join(root, 'gugu-home')
  const managed = join(guguHome, 'agent-homes', 'antigravity', '.gemini')
  const file = join(managed, 'config', 'mcp_config.json')
  mkdirSync(join(managed, 'config'), { recursive: true })
  const mine = { command: 'node', args: ['/home/me/server.mjs'] }
  // The person's own server under one of those names does not run the relay.
  const theirs = { command: 'node', args: ['/home/me/computer.mjs'] }
  // Written by an older version, installed elsewhere, when the Computer Use App had tools of its own.
  const old = (name: string) => ({ command: 'C:\\old\\Gugu.exe', args: ['C:\\old\\runtime\\gugu-mcp-stdio-relay.mjs', name] })
  writeFileSync(file, JSON.stringify({ mcpServers: {
    mine,
    'computer-use': theirs,
    'computer-use-gugu': old('computer-use-gugu'),
    'browser-use-gugu': old('browser-use-gugu'),
    // Another account of this computer shares the file; this one knows nothing of its App.
    'workspace-gugu': old('workspace-gugu'),
  } }))

  const materialization = pluginRegistry.get('antigravity')!.behavior.sessionBundle!.materialize(
    { surface: 'acp', lifecycle: 'fresh', cwd: root },
    {
      mcpServers: [{ name: 'gugu', transport: 'http', url: 'http://127.0.0.1:1/mcp', owner: 'gugu' }],
      env: { GUGU_HOME: guguHome, GEMINI_HOME: managed }, model: null, autonomy: null, promptBlocks: {}, packages: [],
    } as unknown as SessionCapabilityBundle,
  )
  await applySessionMaterialization({ cwd: root, guguHome, materialization })

  const servers = JSON.parse(readFileSync(file, 'utf8')).mcpServers
  expect(Object.keys(servers).sort()).toEqual(['computer-use', 'gugu-mcp', 'mine', 'workspace-gugu'])
  expect(servers['computer-use']).toEqual(theirs)
  expect(servers.mine).toEqual(mine)
})
