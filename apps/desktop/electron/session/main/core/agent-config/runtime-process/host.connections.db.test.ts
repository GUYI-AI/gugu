import { installNodeEgress } from '../../../../../foundation/egress/install-node'
/**
 * #2507 宿主这一层(renderer ↔ worker 之间)的两件事,走真的连接表与真的 run context 解析:
 *
 *  1. 「添加连接 → 账号」登的是 CLI 自己那一份:选着一把 API Key 时,登录进程仍按原生起 —— 跑一个假 CLI
 *     (真子进程,环境照 worker 起登录的那一种拼法 `composeAgentSpawnEnv`),看它登进了哪个目录、环境里有没有那把 key;
 *  2. 删掉正在用的连接 = 一次切回原生:护栏(有会话在忙就不切)照旧,点「关掉并切换」才删。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { composeAgentSpawnEnv, type AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import type { AgentConfigRuntimeContract } from '@gugu/session-core/workspace-server';
import type { ContractClient } from '@gugu/session-wire/api';
import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';
import { customModelOptionId } from '@gugu/session-core/models/custom-model';
import { sessions } from '@main/db/schema';
import { releaseCustomModelForwarders } from '@main/core/agents/custom-model-forwarder';

const state = vi.hoisted(() => ({
  fixture: null as RegistryFixture | null,
  home: '',
  userHome: '',
  cli: '',
  busy: false,
  switches: [] as Array<{ providerId: string; connectionId: string; stopBusySessions?: boolean }>,
}));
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
vi.mock('@main/lib/logger', () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => log };
  return { log };
});
vi.mock('@main/lib/host-ipc', () => ({ getHostIpc: vi.fn() }));
vi.mock('@main/worker-manifest', () => ({ desktopWorkerPath: () => '/unused' }));
vi.mock('@main/utils/userEnv', () => ({ loginShellEnv: () => ({}) }));
vi.mock('@main/core/dependencies/host-dependency-ledger', () => ({ buildHostDependencyLedgerSnapshot: vi.fn() }));
vi.mock('@main/core/dependencies/dependency-managers', () => ({ ensureAgentDependenciesProbed: vi.fn(), localDependencyManager: {} }));
vi.mock('@main/core/dependencies/host-dependency-store', () => ({ hostDependencyStore: {} }));
// run context 的真算法(`resolveLocalAgentRunContext`)照跑;只把它够到机器的几处换成临时目录里的东西:
// 用户的 shell 环境(HOME 指到临时的用户家)、这一家的 CLI(下面那个假 CLI)、设置里没填东西。
vi.mock('@main/core/pty/pty-env', () => ({
  buildAgentEnv: () => ({ HOME: state.userHome, PATH: process.env.PATH ?? '', CODEX_HOME: join(state.userHome, '.codex') }),
}));
vi.mock('@main/core/agents/agent-home', () => ({ resolveAgentHomeEnv: async () => ({}) }));
vi.mock('@main/core/acp/transport/local-acp-process-host', () => ({ resolveLocalAgentCli: async () => state.cli }));
vi.mock('@main/core/acp/transport/local-agent-cli', () => ({ resolveLocalAgentCli: async () => state.cli }));
vi.mock('@main/core/agents/acp-bridge', () => ({ resolveHostAcpAdapterEntry: async () => undefined, resolveHostAcpCliVersion: async () => undefined }));
vi.mock('@main/core/settings/provider-settings-service', () => ({ providerOverrideSettings: { getItem: () => undefined } }));
// 切换本身(停会话、交还)由 subscription-switch.test.ts 管;这里只记它被怎么叫、在忙时照它拒,不忙就真换。
vi.mock('@main/core/sessions/subscription-switch', () => ({
  switchSubscription: vi.fn(
    async (providerId: string, connectionId: string, nativeEnv: Record<string, string | undefined>, options: { stopBusySessions?: boolean } = {}) => {
      state.switches.push({ providerId, connectionId, ...(options.stopBusySessions ? { stopBusySessions: true } : {}) });
      const { SubscriptionSessionsBusyError } = await import('@main/core/sessions/subscription-sessions-busy');
      if (state.busy && !options.stopBusySessions) throw new SubscriptionSessionsBusyError(providerId, 1);
      const { selectHarnessConnection } = await import('@main/core/agents/harness-connections');
      await selectHarnessConnection(providerId, connectionId, { nativeEnv });
    }
  ),
}));

vi.mock('@main/core/sessions/subscription-migration', () => ({ liveSessions: () => [] }));

const { withHostResolvedCli } = await import('./host');
const { resolveLocalAgentRunContext } = await import('@main/core/agents/agent-run-context');
const { createHarnessConnection, harnessLoginConnectionId, listHarnessConnections, resolveHarnessConnection } = await import(
  '@main/core/agents/harness-connections'
);

/**
 * 一个假 CLI:`login` 把「登上了」写进**它自己的目录**(`$HOME/.fake-cli`),顺手记下它拿到的整份环境。
 * 读登录态的那一侧(下面的假 worker)看同一个目录 —— 与真 CLI「登录写哪、状态就读哪」同一个关系。
 */
const FAKE_CLI = `
const fs = require('node:fs');
const path = require('node:path');
const own = path.join(process.env.HOME, '.fake-cli');
fs.mkdirSync(own, { recursive: true });
fs.writeFileSync(path.join(own, 'credentials.json'), JSON.stringify({ signedIn: true }));
fs.writeFileSync(path.join(own, 'login-env.json'), JSON.stringify({ env: process.env, argv: process.argv.slice(2) }));
`;

type Started = { input: { providerId: string; connectionId?: string; runContext: AgentRunContext }; env: Record<string, string>; exitCode: number | null };
let started: Started[];
let refreshed: Array<{ providerId: string; connectionId?: string; runContext: AgentRunContext }>;

/** 假 worker:起登录 = 真跑那个 CLI,环境照 worker 的拼法(`buildLoginCommand` 里就是这一句)。 */
const worker = {
  startLogin: async (input: Started['input']) => {
    const env = composeAgentSpawnEnv(input.runContext);
    const cli = input.runContext.cli.kind === 'resolved' ? input.runContext.cli.path : '';
    const run = spawnSync(process.execPath, [cli, 'auth', 'login', ...input.runContext.extraArgs], { env, encoding: 'utf8' });
    started.push({ input, env, exitCode: run.status });
    return { success: true, data: undefined };
  },
  cancelLogin: async () => ({ success: true, data: undefined }),
  // 与 plugin-host 同一条:选中的是 API Key ⇒ 读数就是它;否则看 CLI 自己的目录里登没登上。
  refreshAuthStatus: readFakeCliStatus,
};
async function readFakeCliStatus(input: { providerId: string; connectionId?: string; runContext: AgentRunContext }) {
  refreshed.push(input);
  if (input.runContext.vendorKeyAccount) return { success: true, data: { kind: 'authenticated', credentialKind: 'api-key' } };
  const home = composeAgentSpawnEnv(input.runContext).HOME;
  const signedIn = existsSync(join(home, '.fake-cli', 'credentials.json'));
  return { success: true, data: signedIn ? { kind: 'authenticated' } : { kind: 'unauthenticated' } };
}
const host = withHostResolvedCli(worker as unknown as ContractClient<AgentConfigRuntimeContract>);

beforeEach(async () => {
  state.home = await mkdtemp(join(tmpdir(), 'gugu-host-connections-'));
  state.userHome = join(state.home, 'user');
  vi.stubEnv('GUGU_HOME', join(state.home, 'gugu-home'));
  state.cli = join(state.home, 'fake-cli.cjs');
  await writeFile(state.cli, FAKE_CLI);
  state.busy = false;
  state.switches = [];
  started = [];
  refreshed = [];
  state.fixture = await openRegistryFixture('empty');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  state.fixture?.close();
  state.fixture = null;
  await rm(state.home, { recursive: true, force: true });
});

async function selectKey(providerId: string, apiKey: string): Promise<string> {
  const key = await createHarnessConnection({ providerId, kind: 'account', apiKey });
  expect(await host.selectConnection({ providerId, connectionId: key.id })).toEqual({ success: true, data: undefined });
  expect((await listHarnessConnections(providerId)).find((connection) => connection.current)?.id).toBe(key.id);
  return key.id;
}

it('a CLI sign-in while an API key is selected signs in the CLI’s own configuration and never sees the key', async () => {
  const keyId = await selectKey('mimocode', 'mimo-secret');
  // 对照:改之前登录按「默认连接」解析 —— 这把 key 就在那份环境里(所以这条测试守得住回退)。
  expect(JSON.stringify(composeAgentSpawnEnv(await resolveLocalAgentRunContext('mimocode', { role: 'primary' })))).toContain('mimo-secret');
  expect(await host.refreshAuthStatus({ providerId: 'mimocode', connectionId: 'native' })).toMatchObject({ data: { kind: 'unauthenticated' } });

  // 界面的「添加连接 → 账号」(登录窗口读 `native` 那一格),以及没带连接的旧界面:两条都按原生起。
  for (const target of [{ connectionId: 'native' }, {}]) {
    started = [];
    expect(await host.startLogin({ providerId: 'mimocode', methodId: 'mimocode-login', ...target })).toEqual({ success: true, data: undefined });
    const [login] = started;
    expect(login.exitCode).toBe(0);
    expect(login.input.connectionId).toBe(target.connectionId);
    expect(login.input.runContext.connectionId).toBeUndefined();
    expect(login.input.runContext.credentialEnv).toBeUndefined();
    expect(login.input.runContext.vendorKeyAccount).toBeUndefined();
    expect(JSON.stringify(login.input.runContext)).not.toContain('mimo-secret');
    // 子进程自己记下的那份环境与参数:没有这把 key。
    const seen = JSON.parse(readFileSync(join(state.userHome, '.fake-cli', 'login-env.json'), 'utf8')) as { env: Record<string, string>; argv: string[] };
    expect(JSON.stringify(seen)).not.toContain('mimo-secret');
    expect(seen.env.HOME).toBe(state.userHome);
  }

  // 登进的是 CLI 自己的目录(用户的家),❌ 哪个连接的保管目录。
  expect(existsSync(join(state.userHome, '.fake-cli', 'credentials.json'))).toBe(true);
  expect(existsSync(join(state.home, 'harness-connections'))).toBe(false);
  // 「现有 CLI 配置」这一格登上了;选择没动:当前连接还是那把 key,主读数还是它。
  expect(await host.refreshAuthStatus({ providerId: 'mimocode', connectionId: 'native' })).toMatchObject({ data: { kind: 'authenticated' } });
  expect(await host.refreshAuthStatus({ providerId: 'mimocode' })).toMatchObject({ data: { kind: 'authenticated', credentialKind: 'api-key' } });
  expect((await listHarnessConnections('mimocode')).find((connection) => connection.current)?.id).toBe(keyId);
});

it('Claude / Codex account sign-ins still run on the account connection they name', async () => {
  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Work' });
  expect(harnessLoginConnectionId('codex', work.id)).toBe(work.id);
  expect(harnessLoginConnectionId('claude', undefined)).toBeUndefined();
  // 没有连接的家原样(它的 run context 不看这一格)。
  expect(harnessLoginConnectionId('kiro', undefined)).toBeUndefined();
  await host.startLogin({ providerId: 'codex', methodId: 'codex-login', connectionId: work.id });
  expect(started[0].input.runContext).toMatchObject({
    connectionId: work.id,
    configRootEnv: { CODEX_HOME: join(state.home, 'harness-connections', 'codex', work.id, '.codex') },
  });
});

it('commits a Codex switch without a separate CLI sign-in status request', async () => {
  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Work' });
  expect(await host.selectConnection({ providerId: 'codex', connectionId: work.id })).toEqual({ success: true, data: undefined });
  expect(state.switches).toEqual([{ providerId: 'codex', connectionId: work.id }]);
  expect(await state.fixture!.registry.getDefaultAccountId('harness:codex')).toBe(work.id);
  expect(refreshed).toEqual([]);
});

it('switches to a signed-in Antigravity account', async () => {
  const account = await createHarnessConnection({ providerId: 'antigravity', kind: 'account', name: 'Antigravity 1' });
  const reads: Array<string | undefined> = [];
  worker.refreshAuthStatus = (async (input: { providerId: string; connectionId?: string }) => {
    reads.push(input.connectionId);
    return { success: true, data: { kind: 'authenticated' } };
  }) as typeof worker.refreshAuthStatus;
  try {
    expect(await host.selectConnection({ providerId: 'antigravity', connectionId: account.id })).toEqual({ success: true, data: undefined });
  } finally {
    worker.refreshAuthStatus = readFakeCliStatus;
  }
  expect(reads[0]).toBe(account.id);
  expect(await state.fixture!.registry.getDefaultAccountId('harness:antigravity')).toBe(account.id);
});

it('removing an Antigravity account cancels the sign-in it started, and a key connection’s own sign-in', async () => {
  const account = await createHarnessConnection({ providerId: 'antigravity', kind: 'account', name: 'Antigravity 1' });
  const other = await createHarnessConnection({ providerId: 'mimocode', kind: 'account', apiKey: 'other-secret' });
  const cancelled: Array<{ providerId: string; connectionId?: string }> = [];
  worker.cancelLogin = (async (input: { providerId: string; connectionId?: string }) => {
    cancelled.push(input);
    return { success: true, data: undefined };
  }) as typeof worker.cancelLogin;
  try {
    expect(await host.removeConnection({ providerId: 'antigravity', connectionId: account.id })).toEqual({ success: true, data: undefined });
    expect(await host.removeConnection({ providerId: 'mimocode', connectionId: other.id })).toEqual({ success: true, data: undefined });
  } finally {
    worker.cancelLogin = async () => ({ success: true, data: undefined });
  }
  expect(cancelled).toEqual([
    { providerId: 'antigravity', connectionId: account.id },
    { providerId: 'mimocode', connectionId: other.id },
  ]);
});

it('removing the only, current key goes through the switch: refused while a session is busy, then falls back to native', async () => {
  const keyId = await selectKey('mimocode', 'mimo-secret');
  state.switches = [];
  state.busy = true;
  const refused = await host.removeConnection({ providerId: 'mimocode', connectionId: keyId });
  expect(refused).toMatchObject({ success: false, error: { type: 'invalid-state', sessionsBusy: { providerId: 'mimocode', count: 1 } } });
  expect(state.switches).toEqual([{ providerId: 'mimocode', connectionId: 'native' }]);
  // 被拒就什么都没动:它还在、还是当前的。
  expect((await listHarnessConnections('mimocode')).map((connection) => [connection.id, connection.current])).toEqual([
    ['native', false],
    [keyId, true],
  ]);

  // 「关掉并切换」:同一个删除带上 stopBusySessions。
  refreshed = [];
  expect(await host.removeConnection({ providerId: 'mimocode', connectionId: keyId, stopBusySessions: true })).toEqual({ success: true, data: undefined });
  expect(state.switches.at(-1)).toEqual({ providerId: 'mimocode', connectionId: 'native', stopBusySessions: true });
  expect(await listHarnessConnections('mimocode')).toEqual([{ id: 'native', kind: 'native', name: '', current: true, endpoint: undefined }]);
  expect(await resolveHarnessConnection('mimocode', { sessionId: 'any' })).toEqual({});
  // 主读数跟着换回原生(没带连接的那一次读数,run context 里没有 key)。
  expect(refreshed.at(-1)).toMatchObject({ providerId: 'mimocode' });
  expect(refreshed.at(-1)?.connectionId).toBeUndefined();
  expect(refreshed.at(-1)?.runContext.vendorKeyAccount).toBeUndefined();
});

it('removing a connection that is not current switches nothing', async () => {
  const keyId = await selectKey('mimocode', 'mimo-secret');
  const other = await createHarnessConnection({ providerId: 'mimocode', kind: 'account', apiKey: 'other-secret' });
  state.switches = [];
  state.busy = true;
  expect(await host.removeConnection({ providerId: 'mimocode', connectionId: other.id })).toEqual({ success: true, data: undefined });
  expect(state.switches).toEqual([]);
  expect((await listHarnessConnections('mimocode')).map((connection) => connection.id)).toEqual(['native', keyId]);
  // 原生那一份删不掉,也不会为它先切一次。
  expect(await host.removeConnection({ providerId: 'mimocode', connectionId: 'native' })).toMatchObject({ success: false });
  expect(state.switches).toEqual([]);
});

it('custom providers are saved and tested in the host without exposing the key', async () => {
  const input = { name: 'Custom', apiKey: 'provider-secret', preset: null, endpoints: [{ protocol: 'openai-responses' as const, baseUrl: 'https://provider.test/v1' }], models: [{ id: 'm1' }] };
  const created = await host.saveCustomModel(input);
  expect(created.success).toBe(true);
  if (!created.success) throw new Error('save failed');
  expect(created.data).toMatchObject({ name: 'Custom', keySaved: true, models: [{ id: 'm1' }] });
  expect(JSON.stringify(await host.listCustomModels())).not.toContain('provider-secret');
  const updated = await host.saveCustomModel({ ...input, apiKey: undefined, id: created.data.id, models: [{ id: 'm2' }] });
  expect(updated).toMatchObject({ success: true, data: { models: [{ id: 'm2' }] } });
  expect(await host.removeCustomModel({ connectionId: created.data.id })).toMatchObject({ success: true });
  expect(await host.listCustomModels()).toMatchObject({ success: true, data: [] });
});

installNodeEgress()

it.skipIf(process.platform === 'darwin')('routes a native CLI through the selected source and refuses to log the terminal out', async () => {
  const providerId = 'claude';
  const personal = join(state.userHome, '.claude');
  const file = join(personal, '.credentials.json');
  vi.stubEnv('CLAUDE_CONFIG_DIR', personal);
  await mkdir(personal, { recursive: true });
  const credentials = JSON.stringify({ claudeAiOauth: { accessToken: 'fixture' } });
  await writeFile(file, credentials);
  expect(await host.setSignInSource({ providerId, source: 'terminal' })).toMatchObject({ success: true });
  const ctx = await resolveLocalAgentRunContext(providerId, { role: 'primary' });
  const profile = composeAgentSpawnEnv(ctx).CLAUDE_CONFIG_DIR;
  expect(profile).not.toBe(personal);
  expect(readFileSync(join(profile, '.credentials.json'), 'utf8')).toBe(credentials);
  const result = await host.removeConnection({ providerId, connectionId: 'native' });
  expect(result.success).toBe(false);
  expect(JSON.stringify(result)).toMatch(/terminal/i);
  expect(state.switches).toEqual([]);
  expect(await host.setSignInSource({ providerId, source: 'gugu' })).toMatchObject({ success: true });
  expect(readFileSync(file, 'utf8')).toBe(credentials);
});

it('launches a custom Codex session after terminal logout and still refuses an unconfigured subscription', async () => {
  const providerId = 'codex';
  const personal = join(state.userHome, '.codex');
  vi.stubEnv('CODEX_HOME', personal);
  await mkdir(personal, { recursive: true });
  const file = join(personal, 'auth.json');
  await writeFile(file, JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'fixture-personal' }));
  expect(await host.setSignInSource({ providerId, source: 'terminal' })).toMatchObject({ success: true });
  const saved = await host.saveCustomModel({ name: 'Independent', apiKey: 'fixture-custom', preset: null,
    endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://provider.invalid/v1' }], models: [{ id: 'm1' }] });
  if (!saved.success) throw new Error('save failed');
  const model = customModelOptionId({ connectionId: saved.data.id, modelId: 'm1' });
  state.fixture!.sqlite.exec("INSERT INTO projects (id, name, path) VALUES ('project','Project','/repo')");
  state.fixture!.db.insert(sessions).values({ id: 'custom', projectId: 'project', provider: providerId,
    runtime: 'acp', config: { version: '1', type: 'acp', model } }).run();
  await rm(file);
  try {
    const ctx = await resolveLocalAgentRunContext(providerId, { role: 'acp', sessionId: 'custom' });
    expect(ctx.connectionId).toBe(saved.data.id);
    expect(ctx.customModel).toMatchObject({ model: 'm1', endpoint: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/) });
    const key = composeAgentSpawnEnv(ctx).OPENAI_API_KEY;
    expect(key).toBeTruthy();
    expect(key).not.toBe('fixture-personal');
    await expect(resolveLocalAgentRunContext(providerId, { role: 'acp', sessionId: 'subscription' })).rejects.toThrow(/terminal/i);
  } finally {
    releaseCustomModelForwarders();
  }
});
