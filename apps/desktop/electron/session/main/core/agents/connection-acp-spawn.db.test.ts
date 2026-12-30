import { releaseCustomModelForwarders } from './custom-model-forwarder';
import { customModelOptionId } from '@gugu/session-core/models/custom-model';
/**
 * #2507 mac1 实机:Codex 选着一把 API Key,聊天(ACP)腿每一轮都是「Missing bearer or basic authentication in header」。
 * 进程里有 OPENAI_API_KEY,可 codex 内置的 openai provider 不读它 —— 要靠连接给的 `-c model_provider=gugu_connection
 * … env_key=OPENAI_API_KEY`,而这几个参数只并进了终端腿的 `extraArgs`,聊天腿起适配器时一个都没递。
 *
 * 这里从头走到尾:真的连接表 → 主进程真的 run context 解析(`resolveLocalAgentRunContext`)→ worker 真的
 * `AgentPluginHost.buildAcpSpawn` 与真的 codex / claude 插件,看适配器拿到的 argv 与环境。
 */
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentPluginHost, createPluginRegistry, type CLIAgentPluginProvider } from '@gugu/session-core/agents/plugins';
import { createLocalPluginFs } from '@gugu/session-core/agents/plugins/helpers';
import { NodeExecutionContext } from '@gugu/session-core/exec';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { noopLogger } from '@gugu/session-shared/logger';
import { createScope } from '@gugu/session-wire/util';
import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';
import { requestNativeCodexAccess } from '@gugu/core/local/codex-native-auth.mjs';
import { releaseNativeCodexAuthSources } from './codex-native-auth-source';

const state = vi.hoisted(() => ({ fixture: null as RegistryFixture | null, home: '', userHome: '', clis: {} as Record<string, string>, envOptions: {} as { agentApiVars?: boolean; includeUserShellEnv?: boolean } }));
// A source-level DB fixture has no emitted desktop worker. Substitute only the SDK read;
// production still parses and applies the policy, including a rejected read.
const readManaged = vi.hoisted(() => vi.fn<(env: NodeJS.ProcessEnv) => Promise<unknown>>());
vi.mock('./claude-managed-settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./claude-managed-settings')>();
  return {
    ...actual,
    managedClaudeModelPolicy: (env: NodeJS.ProcessEnv) => actual.managedClaudeModelPolicy(env, readManaged),
  };
});
vi.mock('@main/db/client', () => ({
  get db() {
    return state.fixture!.db;
  },
}));
vi.mock('@main/core/provider-accounts/provider-account-registry-instance', () => ({
  get providerAccountRegistry() {
    return state.fixture!.registry;
  },
}));
vi.mock('electron', () => ({ app: { getPath: () => state.home } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
// 够到机器的几处换成临时目录里的东西:用户的 shell 环境、这一家的 CLI(会报版本的假程序)、桥入口、设置。
vi.mock('@main/core/pty/pty-env', () => ({
  buildAgentEnv: (options: { agentApiVars?: boolean; includeUserShellEnv?: boolean }) => (state.envOptions = options, {
    HOME: state.userHome,
    PATH: process.env.PATH ?? '',
    CODEX_HOME: join(state.userHome, '.codex'),
    CLAUDE_CONFIG_DIR: join(state.userHome, '.claude'),
  }),
}));
vi.mock('@main/core/agents/agent-home', () => ({
  resolveAgentHomeEnv: async (providerId: string) => providerId === 'codex'
    ? { CODEX_HOME: join(process.env.GUGU_HOME!, 'agent-homes', 'codex', '.codex') } : {},
}));
vi.mock('@main/core/acp/transport/local-acp-process-host', () => ({ resolveLocalAgentCli: async (providerId: string) => state.clis[providerId] }));
vi.mock('@main/core/acp/transport/local-agent-cli', () => ({ resolveLocalAgentCli: async (providerId: string) => state.clis[providerId] }));
vi.mock('@main/core/agents/acp-bridge', () => ({ resolveHostAcpAdapterEntry: async (providerId: string) => `/bridge/${providerId}-acp.mjs`, resolveHostAcpCliVersion: async () => undefined }));
vi.mock('@main/core/settings/provider-settings-service', () => ({ providerOverrideSettings: { getItem: () => undefined } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataAccountId: () => 'account-a' }));

const { appSettingsService } = await import('../settings/settings-service');
const { resolveLocalAgentRunContext } = await import('./agent-run-context');
const { createHarnessConnection, managedConfigRoot, selectHarnessConnection } = await import('./harness-connections');
const { saveCustomModel, resolveCustomModelLaunch } = await import('./custom-models');
const { connectionModelLaunch } = await import('../../../../sessionpage/connection-model-launch');
const { claudeCustomModelSessionMeta } = await import('./custom-model-run-context');
const { trustedPlatformInputPatch } = await import('../acp/runtime-process/session-meta');

const PLATFORM = {
  providerId: 'gugu_platform',
  providerLabel: 'Gugu',
  baseUrl: 'http://127.0.0.1:1/relay/v1',
  model: 'gpt-5.6-luna',
  apiKey: 'platform-token',
  spawnEnv: {},
};

let scope: ReturnType<typeof createScope>;
let host: AgentPluginHost;

beforeEach(async () => {
  readManaged.mockReset().mockResolvedValue({});
  state.home = await realpath(await mkdtemp(join(tmpdir(), 'gugu-connection-acp-')));
  state.userHome = join(state.home, 'user');
  vi.stubEnv('GUGU_HOME', join(state.home, 'gugu-home'));
  // 版本探针真跑:一个只会报版本的假 CLI,版本高于这一家聊天腿的下界。
  for (const [id, version] of [['codex', 'codex-cli 0.999.0'], ['claude', '9.9.9 (Claude Code)'], ['opencode', '1.999.0']] as const) {
    const path = join(state.home, id);
    await writeFile(path, `#!/bin/sh\necho "${version}"\n`);
    await chmod(path, 0o755);
    state.clis[id] = path;
  }
  state.fixture = await openRegistryFixture('empty');
  scope = createScope({ label: 'connection-acp-spawn', logger: noopLogger });
  const registry = createPluginRegistry<CLIAgentPluginProvider>();
  for (const id of ['codex', 'claude', 'opencode']) registry.register(pluginRegistry.get(id)!);
  host = new AgentPluginHost({
    scope,
    registry,
    fs: createLocalPluginFs(state.userHome),
    homeDir: state.userHome,
    exec: new NodeExecutionContext({ env: { PATH: process.env.PATH ?? '' } }),
  });
});
afterAll(releaseNativeCodexAuthSources);

afterEach(async () => {
  await appSettingsService.reset('autoReviewModel');
  vi.unstubAllEnvs();
  releaseCustomModelForwarders();
  await scope.dispose();
  state.fixture?.close();
  state.fixture = null;
  await rm(state.home, { recursive: true, force: true });
});

/** 聊天会话起适配器 —— 与 worker 同一条:宿主算 run context(role acp,按会话),worker 拿它起。 */
async function acpSpawn(providerId: string, platform?: typeof PLATFORM) {
  if (platform) state.fixture!.sqlite.prepare('UPDATE sessions SET config = ? WHERE id = ?').run(JSON.stringify({ version: '1', type: 'acp' }), 'session-1');
  const runContext = await resolveLocalAgentRunContext(providerId, { role: 'acp', sessionId: 'session-1' });
  const custom = await resolveCustomModelLaunch(providerId, 'session-1');
  const launch = custom && connectionModelLaunch({ providerId, surface: 'cui', ...custom });
  const spawn = await host.buildAcpSpawn(providerId, {
    cwd: state.home, runContext, ...(platform ? { platform } : {}),
    ...(launch ? { capabilitySpawnEnv: launch.spawnEnv, capabilitySpawnArgs: launch.adapterArgs } : {}),
  });
  if (!spawn.success) throw new Error(JSON.stringify(spawn.error));
  return spawn.data;
}

const providerArgs = (args: readonly string[]) => args.filter((arg) => arg.startsWith('model_provider='));

it('a selected Codex API key reaches the chat adapter as its own provider, with the key in OPENAI_API_KEY', async () => {
  const key = await saveCustomModel({ name: 'Provider', apiKey: 'codex-secret', preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://api.openai.com/v1' }], models: [{ id: 'model-two' }] });
  state.fixture!.sqlite.exec("INSERT OR IGNORE INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)').run('session-1', 'project', 'codex', 'acp', JSON.stringify({ version: '1', type: 'acp', model: customModelOptionId({ connectionId: key.id, modelId: 'model-two' }) }));
  const spawn = await acpSpawn('codex');
  // 适配器把自己 argv 原样转给 `codex app-server`(codex-app-server-acp.mjs 的 inheritedArgs)。
  expect(providerArgs(spawn.args)).toEqual(['model_provider="gugu_connection"']);
  expect(spawn.args).toContain('model_providers.gugu_connection.env_key="OPENAI_API_KEY"');
  expect(spawn.args.some((arg) => arg.startsWith('model_providers.gugu_connection.base_url="http://127.0.0.1:'))).toBe(true);
  expect(spawn.env?.OPENAI_API_KEY).toMatch(/^sk-gugu-/);
  // key 只在环境里,❌ 上 argv(进程表人人可读)。
  expect(spawn.args).toContain('model="model-two"');
  expect(JSON.stringify(spawn)).not.toMatch(/codex-secret|custom:/);
});

it('a Gugu platform model still wins over the selected key: its provider only, its token in OPENAI_API_KEY', async () => {
  const key = await saveCustomModel({ name: 'Provider', apiKey: 'codex-secret', preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://api.openai.com/v1' }], models: [{ id: 'model-two' }] });
  state.fixture!.sqlite.exec("INSERT OR IGNORE INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)').run('session-1', 'project', 'codex', 'acp', JSON.stringify({ version: '1', type: 'acp', model: customModelOptionId({ connectionId: key.id, modelId: 'model-two' }) }));
  const spawn = await acpSpawn('codex', PLATFORM);
  expect(providerArgs(spawn.args)).toEqual(['model_provider=gugu_platform']);
  const platformUrl = spawn.args.find((arg) => arg.startsWith('model_providers.gugu_platform.base_url='));
  expect(platformUrl).toBeDefined();
  expect(spawn.args).toContain(platformUrl!.replace('gugu_platform', 'gugu_connection'));
  expect(spawn.env?.OPENAI_API_KEY).toBe('platform-token');
});

it('the native configuration and an account connection add no provider (codex uses its own sign-in)', async () => {
  expect(providerArgs((await acpSpawn('codex')).args)).toEqual([]);
  const account = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Work' });
  // Account routing does not change the Codex model provider.
  expect((await resolveLocalAgentRunContext('codex', { role: 'acp', connectionId: account.id })).connectionArgs).toBeUndefined();
});

it('passes the selected account to Codex while retaining the history directory', async () => {
  const account = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Named' });
  const idToken = Buffer.from(JSON.stringify({ sub: 'named-user' })).toString('base64url');
  const authPath = join(state.home, 'harness-connections', 'codex', account.id, '.codex', 'auth.json');
  await writeFile(authPath, JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { id_token: `h.${idToken}.s`, access_token: 'fixture-account-token', account_id: 'workspace' },
  }));
  await selectHarnessConnection('codex', account.id);
  const spawn = await acpSpawn('codex');
  expect(spawn.env?.CODEX_HOME).toBe(managedConfigRoot('codex'));
  expect(await requestNativeCodexAccess(spawn.env!)).toMatchObject({ accessToken: 'fixture-account-token' });
});

it('a signed-in Codex outside the sandbox is launched word for word as before there was one', async () => {
  const account = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Named' });
  const idToken = Buffer.from(JSON.stringify({ sub: 'named-user' })).toString('base64url');
  await writeFile(join(state.home, 'harness-connections', 'codex', account.id, '.codex', 'auth.json'), JSON.stringify({
    auth_mode: 'chatgpt', tokens: { id_token: `h.${idToken}.s`, access_token: 'fixture-account-token', account_id: 'workspace' },
  }));
  await selectHarnessConnection('codex', account.id);
  const { command, args, env, cwd } = await acpSpawn('codex');
  // The person's own shell settings and API variables go in; both are what leaving the option out means.
  expect([state.envOptions.agentApiVars ?? true, state.envOptions.includeUserShellEnv ?? true]).toEqual([true, true]);
  const plain = (text: string) => text.replaceAll(state.home, '<home>').replaceAll(process.execPath, '<node>').replaceAll(process.env.PATH ?? '', '<path>')
    .replaceAll(account.id, '<account>').replaceAll(env!.GUGU_CODEX_NATIVE_AUTH_BEARER!, '<bearer>').replace(/127\.0\.0\.1:\d+\/native\/\w+/, '<sign-in>');
  expect(JSON.parse(plain(JSON.stringify({ command, args, env, cwd })))).toMatchInlineSnapshot({ env: { GUGU_CODEX_NOTIFY_CONFIG: expect.stringContaining('GUGU_HOOK_PORT') } }, `
    {
      "args": [
        "/bridge/codex-acp.mjs",
        "-c",
        "projects={ "<home>" = { trust_level = "trusted" } }",
      ],
      "command": "<node>",
      "cwd": "<home>",
      "env": {
        "CLAUDE_CONFIG_DIR": "<home>/user/.claude",
        "CODEX_HOME": "<home>/gugu-home/agent-homes/codex/.codex",
        "ELECTRON_RUN_AS_NODE": "1",
        "GUGU_CODEX_BIN": "<home>/codex",
        "GUGU_CODEX_MANAGED_SUBSCRIPTION": "1",
        "GUGU_CODEX_NATIVE_AUTH_BEARER": "<bearer>",
        "GUGU_CODEX_NATIVE_AUTH_ENDPOINT": "http://<sign-in>",
        "GUGU_CODEX_NATIVE_AUTH_ROOT": "<home>/harness-connections/codex/<account>/.codex",
        "GUGU_CODEX_NOTIFY_CONFIG": StringContaining "GUGU_HOOK_PORT",
        "HOME": "<home>/user",
        "NO_PROXY": "localhost,127.0.0.1,::1",
        "PATH": "<path>",
        "no_proxy": "localhost,127.0.0.1,::1",
      },
    }
  `);
});

it('Claude keeps its ACP options and receives the selected upstream model through a protected settings file', async () => {
  const key = await saveCustomModel({ name: 'Provider', apiKey: 'claude-secret', preset: null, endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com' }], models: [{ id: 'model-two' }] });
  state.fixture!.sqlite.exec("INSERT OR IGNORE INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)').run('session-1', 'project', 'claude', 'acp', JSON.stringify({ version: '1', type: 'acp', model: customModelOptionId({ connectionId: key.id, modelId: 'model-two' }) }));
  const spawn = await acpSpawn('claude');
  expect(spawn.env?.ANTHROPIC_AUTH_TOKEN).toMatch(/^sk-gugu-/);
  expect(spawn.env?.ANTHROPIC_MODEL).toBe('model-two');
  expect(JSON.stringify(spawn)).not.toMatch(/claude-secret|custom:/);
  expect(spawn.args).not.toContain('--settings');
  const sessionMeta = (await claudeCustomModelSessionMeta('session-1'))!;
  const settings = sessionMeta.claudeCode.options.settings!;
  const baseline = {
    env: { CLAUDE_CONFIG_DIR: '/kept-config' },
    allowedTools: ['mcp__gugu__read'],
    disallowedTools: ['Write'],
    persistSession: false,
    plugins: [{ type: 'local', path: '/plugin' }],
  };
  expect(trustedPlatformInputPatch({ kind: 'session-meta', sessionMeta }, {
    sessionMeta: { claudeCode: { options: baseline } },
  })).toEqual({
    sessionMeta: { claudeCode: { options: { ...baseline, settings, model: 'model-two' } } },
  });
  try {
    if (process.platform !== 'win32') expect((await stat(settings)).mode & 0o777).toBe(0o600);
    const document = await readFile(settings, 'utf8');
    expect(document).not.toMatch(/claude-secret|custom:/);
    expect(JSON.parse(document).env).toMatchObject({ ANTHROPIC_MODEL: 'model-two', CLAUDE_CODE_EFFORT_LEVEL: '' });
    const terminal = await resolveLocalAgentRunContext('claude', { role: 'tui', sessionId: 'session-1' });
    expect(terminal.extraArgs).toEqual(['--settings', settings]);
    expect(terminal.extraArgs.join(' ')).not.toContain('sk-gugu-');
  } finally {
    await rm(settings, { force: true });
  }
});

it('the OpenCode writer and process receive the upstream model ID from the stored selection', async () => {
  const modelId = 'family:model';
  const connection = await saveCustomModel({
    name: 'Provider', apiKey: 'opencode-secret', preset: null,
    endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://provider.test/v1' }],
    models: [{ id: modelId }],
  });
  state.fixture!.sqlite.exec("INSERT INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)')
    .run('session-1', 'project', 'opencode', 'acp', JSON.stringify({
      version: '1', type: 'acp', model: customModelOptionId({ connectionId: connection.id, modelId }),
    }));
  const spawn = await acpSpawn('opencode');
  const config = JSON.parse(spawn.env!.OPENCODE_CONFIG_CONTENT!);
  expect(config.model).toBe(`api-key-connection/${modelId}`);
  expect(config.provider['api-key-connection'].models).toHaveProperty([modelId]);
  expect(JSON.stringify(spawn)).not.toMatch(/opencode-secret|custom:/);
});

async function claudeOnCompatibleConnection() {
  const connection = await saveCustomModel({ name: 'Compatible', apiKey: 'fixture-upstream-key', preset: null,
    endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://compatible.example/v1' }],
    models: [{ id: 'claude-sonnet-5' }, { id: 'claude-haiku-5-5' }, { id: 'glm-5' }],
  });
  state.fixture!.sqlite.exec("INSERT INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)')
    .run('session-1', 'project', 'claude', 'acp', JSON.stringify({ version: '1', type: 'acp', model: customModelOptionId({ connectionId: connection.id, modelId: 'claude-sonnet-5' }) }));
  return connection;
}
async function claudeSessionSettings() {
  // Use the same isolated Claude config root as the launch; a shared HOME would reuse another test's policy.
  const meta = (await claudeCustomModelSessionMeta('session-1', undefined, {
    env: { HOME: state.userHome, CLAUDE_CONFIG_DIR: join(state.userHome, '.claude') },
  }))!;
  return JSON.parse(await readFile(meta.claudeCode.options.settings!, 'utf8'));
}

it.each(['default', 'same'] as const)('delivers the global reviewer through the same API connection (%s)', async selection => {
  const connection = await claudeOnCompatibleConnection();
  if (selection === 'same') await appSettingsService.update('autoReviewModel', { kind: 'custom', connectionId: connection.id, modelId: 'claude-haiku-5-5' });
  const reviewer = selection === 'same' ? 'claude-haiku-5-5' : 'claude-sonnet-5';
  const spawn = await acpSpawn('claude');
  expect(spawn.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(reviewer);
  expect(spawn.env.ANTHROPIC_MODEL).toBe('claude-sonnet-5');
  expect(spawn.autoReviewAllowed).toBe(true);
  expect(spawn.autoReviewer).toEqual({ label: selection === 'same' ? 'claude-haiku-5-5 (Compatible)' : reviewer, kind: 'connection' });
  const settings = await claudeSessionSettings();
  expect(settings.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(reviewer);
  expect(settings.env.ANTHROPIC_MODEL).toBe('claude-sonnet-5');
  expect(settings.env.ANTHROPIC_BASE_URL).toContain(`/r/${connection.id}/`);
  expect(settings.permissions?.disableAutoMode).toBeUndefined();
  expect(JSON.stringify(spawn)).not.toContain('fixture-upstream-key');
});

it.each(['empty', 'limited', 'unreadable'] as const)('uses the managed settings read result for a reviewer (%s)', async (read) => {
  const connection = await claudeOnCompatibleConnection();
  await appSettingsService.update('autoReviewModel', { kind: 'custom', connectionId: connection.id, modelId: 'claude-haiku-5-5' });
  if (read === 'empty') readManaged.mockResolvedValue({});
  if (read === 'limited') readManaged.mockResolvedValue({ availableModels: ['claude-sonnet-5'] });
  if (read === 'unreadable') readManaged.mockRejectedValue(new Error('fixture managed settings read failed'));

  const spawn = await acpSpawn('claude');
  const settings = await claudeSessionSettings();
  const allowed = read === 'empty';
  // Successful results are shared by both launch paths; an unreadable result is not cached.
  expect(readManaged).toHaveBeenCalledTimes(read === 'unreadable' ? 2 : 1);
  expect(spawn.env.ANTHROPIC_MODEL).toBe('claude-sonnet-5');
  expect(spawn.autoReviewAllowed).toBe(allowed);
  expect(spawn.autoReviewReason).toBe(allowed ? undefined : 'taskConfig.reviewReviewerExcluded');
  expect(spawn.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(allowed ? 'claude-haiku-5-5' : undefined);
  expect(settings.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(allowed ? 'claude-haiku-5-5' : undefined);
  expect(settings.permissions?.disableAutoMode).toBe(allowed ? undefined : 'disable');
});

it.each([
  { name: 'disables tool search for the DeepSeek preset', preset: 'deepseek', baseUrl: 'https://api.deepseek.com/anthropic', flag: 'false' },
  { name: 'leaves the default for the official Anthropic preset', preset: 'anthropic', baseUrl: 'https://api.anthropic.com/v1/messages', flag: undefined },
  { name: 'disables tool search for a manually entered address', preset: null, baseUrl: 'https://api.anthropic.com', flag: 'false' },
  { name: 'disables tool search for an overridden route on the Anthropic preset', preset: 'anthropic', baseUrl: 'https://api.anthropic.com',
    routeUrl: 'https://compatible.example/v1', flag: 'false' },
])('$name in both the spawn env and the settings document', async ({ preset, baseUrl, routeUrl, flag }) => {
  const key = await saveCustomModel({
    name: 'Provider', apiKey: 'claude-secret', preset, models: [{ id: 'model-two' }],
    endpoints: [{ protocol: 'anthropic-messages', baseUrl }],
    ...(routeUrl ? { routes: [{ id: '00000000-0000-4000-8000-000000000001', incoming: 'any', outgoing: 'anthropic-messages', baseUrl: routeUrl }] } : {}),
  });
  state.fixture!.sqlite.exec("INSERT OR IGNORE INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)').run('session-1', 'project', 'claude', 'acp', JSON.stringify({ version: '1', type: 'acp', model: customModelOptionId({ connectionId: key.id, modelId: 'model-two' }) }));
  const spawn = await acpSpawn('claude');
  expect(spawn.env.ENABLE_TOOL_SEARCH).toBe(flag);
  expect((await claudeSessionSettings()).env.ENABLE_TOOL_SEARCH).toBe(flag);
});

it.each([
  { name: 'no list and no Claude name', modelId: 'ark-code-latest', force: '1' },
  { name: 'a list without Claude', modelId: 'glm-5.4', catalogModels: ['glm-5.4', 'deepseek-v4-pro'], force: '1' },
  { name: 'a Claude session model', modelId: 'claude-sonnet-5', force: undefined },
  { name: 'Claude in the list', modelId: 'glm-5.4', catalogModels: ['glm-5.4', 'claude-haiku-5-5'], force: undefined },
  { name: 'another enabled Claude model', modelId: 'glm-5.4', others: [{ id: 'claude-sonnet-5' }], force: undefined },
  { name: 'a switched-off Claude model', modelId: 'glm-5.4', disabledModels: [{ id: 'claude-sonnet-5' }], force: undefined },
])('forces one model on every subagent only when the address is not known to serve Claude: $name', async ({ modelId, catalogModels, others = [], disabledModels, force }) => {
  const connection = await saveCustomModel({ name: 'Provider', apiKey: 'claude-secret', preset: null, models: [{ id: modelId }, ...others], catalogModels, disabledModels,
    endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://relay.example' }] });
  state.fixture!.sqlite.exec("INSERT OR IGNORE INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)').run('session-1', 'project', 'claude', 'acp', JSON.stringify({ version: '1', type: 'acp', model: customModelOptionId({ connectionId: connection.id, modelId }) }));
  for (const env of [(await acpSpawn('claude')).env, (await claudeSessionSettings()).env]) {
    expect(env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE).toBe(force);
    // The settings document outranks the user's own settings: naming a model there would replace the one they set.
    expect(env).not.toHaveProperty('CLAUDE_CODE_SUBAGENT_MODEL');
  }
});

// unreviewable: GLM on an Anthropic-format connection, whose verdict the CLI cannot parse.
it.each(['missing', 'unlisted', 'unreviewable'] as const)('turns Auto mode off when the picked reviewer is gone or cannot review (%s), never reviewing with the main model', async change => {
  const connection = await claudeOnCompatibleConnection();
  await appSettingsService.update('autoReviewModel', {
    kind: 'custom', connectionId: change === 'missing' ? '00000000-0000-4000-8000-000000000001' : connection.id,
    modelId: change === 'unlisted' ? 'no-longer-listed' : change === 'unreviewable' ? 'glm-5' : 'claude-haiku-5-5',
  });
  const spawn = await acpSpawn('claude');
  expect(spawn.autoReviewAllowed).toBe(false);
  expect(spawn.autoReviewUnavailable).toBe(true);
  expect(spawn.autoReviewReason).toBe('taskConfig.reviewPreferenceUnavailable');
  expect(spawn.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBeUndefined();
  const settings = await claudeSessionSettings();
  expect(settings.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBeUndefined();
  expect(settings.permissions).toEqual({ disableAutoMode: 'disable' });
});

it('names a reviewer on another connection by a per-session alias the forwarder diverts', async () => {
  await claudeOnCompatibleConnection();
  const relay = await saveCustomModel({ name: 'Relay', apiKey: 'fixture-relay-key', preset: null,
    endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://relay.example' }], models: [{ id: 'claude-haiku-5-5', label: 'Haiku 5.5' }],
  });
  await appSettingsService.update('autoReviewModel', { kind: 'custom', connectionId: relay.id, modelId: 'claude-haiku-5-5' });
  const spawn = await acpSpawn('claude');
  expect(spawn.autoReviewAllowed).toBe(true);
  expect(spawn.autoReviewer).toEqual({ label: 'Haiku 5.5 (Relay)', kind: 'connection' });
  expect(spawn.env.CLAUDE_CODE_AUTO_MODE_MODEL).toMatch(/^gugu-reviewer-[0-9a-f]{16}$/);
  expect(JSON.stringify(spawn)).not.toMatch(/fixture-relay-key|fixture-upstream-key/);
});

it('carries the missing-main-model review veto through the host spawn contract', async () => {
  const connection = await saveCustomModel({ name: 'Default-only compatible', apiKey: 'fixture-upstream-key', preset: null,
    endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://compatible.example/v1' }], models: [],
  });
  state.fixture!.sqlite.exec("INSERT INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)')
    .run('session-1', 'project', 'claude', 'acp', JSON.stringify({ version: '1', type: 'acp', model: customModelOptionId({ connectionId: connection.id }) }));
  const spawn = await acpSpawn('claude');
  expect(spawn.autoReviewAllowed).toBe(false);
  expect(spawn.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBeUndefined();
});

it.each([false, true])('resolves a blocked classifier main model before native spawn (listed Haiku=%s)', async hasHaiku => {
  const connection = await saveCustomModel({ name: 'Compatible', apiKey: 'fixture-upstream-key', preset: null,
    endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://compatible.example/v1' }],
    models: [{ id: 'claude-opus-5' }, ...(hasHaiku ? [{ id: 'claude-haiku-5-5' }] : [])],
  });
  state.fixture!.sqlite.exec("INSERT INTO projects (id,name,path) VALUES ('project','Project','/repo')");
  state.fixture!.sqlite.prepare('INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES (?,?,?,?,?)')
    .run('session-1', 'project', 'claude', 'acp', JSON.stringify({ version: '1', type: 'acp', model: customModelOptionId({ connectionId: connection.id, modelId: 'claude-opus-5' }) }));
  const spawn = await acpSpawn('claude');
  expect(spawn.env.ANTHROPIC_MODEL).toBe('claude-opus-5');
  expect(spawn.autoReviewAllowed).toBe(hasHaiku);
  expect(spawn.autoReviewByHaiku).toBe(hasHaiku ? true : undefined);
  expect(spawn.autoReviewUnavailable).toBe(hasHaiku ? undefined : true);
  expect(spawn.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe(hasHaiku ? 'claude-haiku-5-5' : undefined);
});
