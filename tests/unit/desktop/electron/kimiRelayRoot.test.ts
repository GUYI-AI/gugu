import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentHomeSegments } from '@gugu/session-core/agents/plugins'
import { pluginRegistry } from '@gugu/session-plugins/agents'
import { applySessionMaterialization } from '../../../../apps/desktop/electron/session-materialization'

it.each(['acp', 'tui'] as const)('isolates concurrent Kimi %s relay routes while sharing sign-in and history', async surface => {
  const home = await mkdtemp(join(tmpdir(), 'kimi-relay-view-'))
  const root = join(home, ...agentHomeSegments('kimi', '.kimi-code'))
  try {
    await mkdir(join(root, 'credentials'), { recursive: true })
    await mkdir(join(root, 'sessions'), { recursive: true })
    const seed = '[providers.local]\ntype = "openai"\n'
    await writeFile(join(root, 'config.toml'), seed)
    const adapter = pluginRegistry.get('kimi')!.behavior.sessionBundle!
    const start = (id: string) => adapter.materialize({ surface, lifecycle: 'fresh', cwd: home }, {
      mcpServers: [], env: { GUGU_HOME: home }, promptBlocks: {}, autonomy: null, packages: [],
      model: { model: 'shared-name', dialect: 'kimi-model-env', contextWindow: 200_000,
        platformProvider: { baseUrl: 'http://127.0.0.1:44100/' + id + '/v1', apiKey: 'fixture' } },
    })
    const pair = [start('first'), start('second')]
    await Promise.all(pair.map(materialization => applySessionMaterialization({ cwd: home, guguHome: home, materialization })))
    // Both CLIs read after both writes. A last-writer-wins config can only get one of the routes right.
    for (const [index, launch] of pair.entries()) {
      const view = launch.env.KIMI_CODE_HOME ?? root
      const config = await readFile(join(view, 'config.toml'), 'utf8')
      expect(config.includes('/first/v1')).toBe(index === 0)
      expect(config.includes('/second/v1')).toBe(index === 1)
      expect(config.includes('providers.local')).toBe(true)
      for (const name of ['sessions', 'credentials']) {
        expect(await realpath(join(view, name))).toBe(await realpath(join(root, name)))
      }
    }
    expect(await readFile(join(root, 'config.toml'), 'utf8')).toBe(seed)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
