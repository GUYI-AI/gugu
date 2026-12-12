import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * GUYI-AI/gugu-dev#1822: before it answers `initialize`, OpenCode installs the npm plugins named in the user's config
 * and prints nothing, so on a slow network the model-catalog probe judged it stalled. The probe spawn is the production
 * one (the real plugins, the real wiring); only where the binary lives is stubbed. The stand-in behaves like opencode
 * 1.19.6 / mimocode 0.1.15 with an uncached plugin configured (measured 2026-11-30): without `--pure` it stays silent
 * and never answers `initialize`; with `--pure` it answers at once. The stand-in turns that silence into an exit with a
 * reason, so a probe that drops `--pure` fails at once and no case races the clock: the passing case gets the
 * production inactivity limit, however long the stand-in takes to start on a busy machine.
 */
const spawnContext = vi.hoisted(() => ({ cli: '', version: '1.19.6' as string | null }))
vi.mock('@main/db/client', () => ({ db: {} }))
vi.mock('../../../../apps/desktop/electron/session/main/core/acp/transport/local-acp-process-host', () => ({
  resolveLocalAcpSpawnContext: async (providerId: string) => {
    const agentEnv = providerId === 'antigravity' ? { GEMINI_HOME: join(dir, 'managed-gemini') } : {}
    return { cli: spawnContext.cli, agentEnv, runContext: { env: agentEnv }, harnessVersion: spawnContext.version }
  },
}))

const {
  __drainProbesForTest,
  __resetHarnessModelCatalogCache,
  probeHarnessModelCatalog,
  setAcpSpawnResolver,
} = await import('../../../../apps/desktop/electron/session/main/core/agents/harness-model-catalog')
const { getPlugin } = await import('../../../../apps/desktop/electron/session/main/core/agents/plugin-registry')
const { resolveHarnessModelCatalogSpawn } = await import(
  '../../../../apps/desktop/electron/session/main/core/agents/harness-model-catalog-wiring'
)

/** OpenCode 2.x (2.4.3, gpu2 2026-12-01): `acp --pure` exits 1 with `Unrecognized flag: --pure`; without it, answers. */
const V2_PRELUDE = `if (process.argv.includes('--pure')) { process.stderr.write('Unrecognized flag: --pure\\n'); process.exit(1); }
const ready = true;`
const V1_PRELUDE = `if (!process.argv.includes('--pure')) { process.stderr.write('installing plugins: would not answer initialize\\n'); process.exit(3); }
const ready = true;`
const fakeOpencode = (prelude: string) => `#!${process.execPath}
${prelude}
let buf = '';
process.stdin.on('data', (c) => {
  if (!ready) return;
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
const FAKE_OPENCODE = fakeOpencode(V1_PRELUDE)

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gugu-opencode-probe-'))
  spawnContext.cli = join(dir, 'opencode')
  await writeFile(spawnContext.cli, FAKE_OPENCODE)
  await chmod(spawnContext.cli, 0o755)
  __resetHarnessModelCatalogCache()
  setAcpSpawnResolver(resolveHarnessModelCatalogSpawn)
})

afterEach(async () => {
  await __drainProbesForTest()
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
    expect(acp?.catalogProbeOverlay?.(dir, '1.19.6').args).toEqual(['--pure'])
  })
})

it.each([['opencode', 'opencode.json'], ['mimocode', 'mimocode.json'], ['kilocode', 'kilo.json']])(
  '%s: the probe declares full access, so the permission menu offers it', (pluginId, configFile) => {
    const [file] = getPlugin(pluginId).behavior.acp!.catalogProbeOverlay!(dir, '1.19.6').files
    expect(file!.path).toBe(join(dir, configFile))
    expect(JSON.parse(file!.content).agent['full-access']).toMatchObject({ mode: 'primary' })
  })

describe.skipIf(process.platform === 'win32')('OpenCode 2.x model-catalog probe', () => {
  it('runs without --pure, which 2.x does not have, and reads the models', async () => {
    spawnContext.version = '2.4.3'
    await writeFile(spawnContext.cli, fakeOpencode(V2_PRELUDE))
    try {
      const state = await probeHarnessModelCatalog('opencode', 'acp')
      expect(state).toMatchObject({ kind: 'ready', selected: 'opencode-go/deepseek-v4.1-flash' })
    } finally {
      spawnContext.version = '1.19.6'
    }
  })
})

describe.skipIf(process.platform === 'win32')('commands a plugin withholds', () => {
  it('the new-agent page is not offered the Copilot commands that stop permission requests', async () => {
    await writeFile(spawnContext.cli, fakeOpencode('const ready = true;').replace("sessionId: 'ses_probe',",
      `sessionId: 'ses_probe', availableCommands: ['allow-all', 'permissions', 'autopilot', 'review'].map(name => ({ name, description: name })),`))
    expect(await probeHarnessModelCatalog('copilot', 'acp')).toMatchObject({ kind: 'ready', commands: [{ name: 'review' }] })
  })
})

describe('model-catalog spawn declarations', () => {
  it('passes the native config update signal only for the harness that declares it', async () => {
    const kiro = await resolveHarnessModelCatalogSpawn('kiro', 'acp', dir)
    const opencode = await resolveHarnessModelCatalogSpawn('opencode', 'acp', dir)
    expect(kiro).toMatchObject({ command: spawnContext.cli, modelsInConfigUpdate: true })
    expect(opencode).toMatchObject({ command: spawnContext.cli })
    expect(opencode).not.toHaveProperty('modelsInConfigUpdate')
  })

  it('projects the config-options source and advertised authentication declaration', async () => {
    const declared = getPlugin('antigravity').behavior.acp?.authenticateWhenAdvertised
    expect(declared).toBeDefined()
    expect(await resolveHarnessModelCatalogSpawn('antigravity', 'acp', dir)).toMatchObject({
      modelSource: 'config-options',
      authenticateWhenAdvertised: declared,
    })
  })
})
