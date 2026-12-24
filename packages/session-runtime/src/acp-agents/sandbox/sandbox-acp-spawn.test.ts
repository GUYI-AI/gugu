import { describe, expect, it, vi } from 'vitest';
import { createScope } from '@gugu/session-wire/util';
import type { AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import type { AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import { credentialNames, endpointHosts, sandboxAcpSpawn, type SrtLoader } from './sandbox-acp-spawn';

const runContext = (sandbox?: true): AgentRunContext => ({
  cli: { kind: 'resolved', path: '/usr/local/bin/claude' } as AgentRunContext['cli'],
  env: {},
  configRootEnv: { CLAUDE_CONFIG_DIR: '/home/u/.gugu/agent-homes/claude' },
  pinnedEnv: {},
  extraArgs: [],
  ...(sandbox ? { sandbox } : {}),
});

const launch = (): AgentHostAcpSpawn => ({
  command: '/usr/local/bin/node',
  args: ['/opt/gugu/claude-agent-acp/dist/index.js'],
  env: {
    PATH: '/usr/bin',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:34201/relay/abc',
    ANTHROPIC_AUTH_TOKEN: 'real-token',
    OPENAI_API_KEY: '',
  },
  cwd: '/home/u/project',
});

function fakeSrt() {
  const srt = {
    isSupportedPlatform: vi.fn(() => true),
    checkDependencies: vi.fn(() => ({ errors: [], warnings: [] })),
    initialize: vi.fn(async () => {}),
    registerCommandNetworkLists: vi.fn(),
    unregisterCommandNetworkLists: vi.fn(),
    wrapWithSandboxArgv: vi.fn(async (command: string) => ({
      argv: ['/usr/bin/bwrap', '--', '/bin/bash', '-c', command],
      env: { ...process.env, HTTPS_PROXY: 'http://localhost:9999', NO_PROXY: '127.0.0.1,localhost,example.internal', ANTHROPIC_AUTH_TOKEN: 'real-token' },
    })),
  };
  const load: SrtLoader = vi.fn(async () => srt as never);
  return { srt, load };
}

describe('sandboxAcpSpawn', () => {
  it('with the sandbox off returns the very launch it was given and never loads srt', async () => {
    const spawn = launch();
    const before = structuredClone(spawn);
    const { load } = fakeSrt();
    const result = await sandboxAcpSpawn(spawn, { providerId: 'claude', runContext: runContext(), scope: createScope() }, load);
    expect(result).toBe(spawn);
    expect(result).toEqual(before);
    expect(load).not.toHaveBeenCalled();
  });

  it('refuses a harness the sandbox has not been measured with, before loading srt', async () => {
    const { load } = fakeSrt();
    await expect(sandboxAcpSpawn(launch(), { providerId: 'hermes', runContext: runContext(true), scope: createScope() }, load))
      .rejects.toThrow('harness-unsupported');
    expect(load).not.toHaveBeenCalled();
  });

  it('wraps the launch: real credentials stay out, the relay port is reachable through the proxy', async () => {
    const { srt, load } = fakeSrt();
    const scope = createScope();
    const result = await sandboxAcpSpawn(launch(), { providerId: 'claude', runContext: runContext(true), scope }, load);

    expect(result.command).toBe('/usr/bin/bwrap');
    expect(result.cwd).toBe('/home/u/project');
    expect(result.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(result.env.HTTPS_PROXY).toBe('http://localhost:9999');
    expect(result.env.NO_PROXY).toBe('example.internal');
    expect(result.env.TMPDIR).toMatch(/gugu-sandbox-/);
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();

    const [commandId, lists] = srt.registerCommandNetworkLists.mock.calls[0]!;
    expect(lists.allowedDomains).toEqual(['api.anthropic.com', '127.0.0.1:34201']);
    const custom = (srt.wrapWithSandboxArgv.mock.calls[0] as unknown[])[2] as {
      filesystem: { allowWrite: string[] };
      credentials: { envVars: unknown[] };
    };
    expect(custom.filesystem.allowWrite).toEqual(expect.arrayContaining(['/home/u/project', '/home/u/.gugu/agent-homes/claude']));
    expect(custom.credentials.envVars).toEqual([{ name: 'ANTHROPIC_AUTH_TOKEN', mode: 'mask', injectHosts: ['api.anthropic.com'] }]);

    await scope.dispose();
    expect(srt.unregisterCommandNetworkLists).toHaveBeenCalledWith(commandId);
  });
});

describe('launch reading', () => {
  it('finds endpoints and credentials by name', () => {
    expect(endpointHosts({ OPENAI_BASE_URL: 'https://openrouter.ai/api/v1', X_ENDPOINT: 'http://localhost:8080', OTHER: 'https://a.b' }))
      .toEqual({ remote: ['openrouter.ai'], loopback: ['localhost:8080'] });
    expect(credentialNames({ OPENAI_API_KEY: 'k', EMPTY_API_KEY: '', GITHUB_TOKEN_PATH: 'p', DSH_SECRET: 's' }))
      .toEqual(['OPENAI_API_KEY', 'DSH_SECRET']);
  });
});
