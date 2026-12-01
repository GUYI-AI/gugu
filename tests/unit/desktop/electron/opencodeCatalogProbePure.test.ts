import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * GUYI-AI/gugu-dev#1822: before it answers `initialize`, OpenCode installs the npm plugins named in the user's config
 * and prints nothing, so on a slow network the model-catalog probe judged it stalled. The probe spawn is the production
 * one (the real plugins, the real wiring); only where the binary lives is stubbed. The stand-in behaves like opencode
 * 1.19.6 / mimocode 0.1.15 with an uncached plugin configured (measured 2026-11-30): without `--pure` it stays silent
 * and never answers `initialize`; with `--pure` it answers at once.
 */
const spawnContext = vi.hoisted(() => ({ cli: '' }))
vi.mock('@main/db/client', () => ({ db: {} }))
vi.mock('../../../../apps/desktop/electron/session/main/core/acp/transport/local-acp-process-host', () => ({
  resolveLocalAcpSpawnContext: async () => ({ cli: spawnContext.cli, agentEnv: {}, runContext: { env: {} } }),
}))

const {
  __drainProbesForTest,
  __resetHarnessModelCatalogCache,
  __setInactivityLimitForTest,
  probeHarnessModelCatalog,
  setAcpSpawnResolver,
} = await import('../../../../apps/desktop/electron/session/main/core/agents/harness-model-catalog')
const { getPlugin } = await import('../../../../apps/desktop/electron/session/main/core/agents/plugin-registry')
const { resolveHarnessModelCatalogSpawn } = await import(
  '../../../../apps/desktop/electron/session/main/core/agents/harness-model-catalog-wiring'
)

const FAKE_OPENCODE = `#!${process.execPath}
if (!process.argv.includes('--pure')) setInterval(() => {}, 1000); // installing plugins: silent, no answer
let buf = '';
process.stdin.on('data', (c) => {
  if (!process.argv.includes('--pure')) return;
  buf += c.toString();
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
    if (msg.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: {} });
    if (msg.method === 'session/new') reply({ sessionId: 'ses_probe', configOptions: [{ id: 'model', category: 'model',
      type: 'select', currentValue: 'opencode-go/deepseek-v4.1-flash',
      options: [{ value: 'opencode-go/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] }] });
  }
});
`

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gugu-opencode-probe-'))
  spawnContext.cli = join(dir, 'opencode')
  await writeFile(spawnContext.cli, FAKE_OPENCODE)
  await chmod(spawnContext.cli, 0o755)
  __resetHarnessModelCatalogCache()
  // The stand-in without `--pure` never answers: a short limit makes a regression fail fast instead of hanging.
  __setInactivityLimitForTest(2_000)
  setAcpSpawnResolver(resolveHarnessModelCatalogSpawn)
})

afterEach(async () => {
  await __drainProbesForTest()
  __setInactivityLimitForTest(null)
  setAcpSpawnResolver(async () => null)
  await rm(dir, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('opencode-family model-catalog probe skips external plugins', () => {
  it.each(['opencode', 'mimocode'])('%s: the probe runs --pure and reads the models', async (pluginId) => {
    const state = await probeHarnessModelCatalog(pluginId, 'acp')
    expect(state).toMatchObject({ kind: 'ready', selected: 'opencode-go/deepseek-v4.1-flash' })
  })

  it.each(['opencode', 'mimocode'])('%s: a real session still loads the plugins (no --pure on its spawn)', (pluginId) => {
    const acp = getPlugin(pluginId).behavior.acp
    const spawn = acp?.buildSpawn({ cwd: dir, programs: {}, env: {}, cli: spawnContext.cli } as never)
    expect(spawn?.args).not.toContain('--pure')
    expect(acp?.catalogProbeOverlay?.(dir).args).toEqual(['--pure'])
  })
})
