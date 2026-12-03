import { expect, it, vi } from 'vitest';
import { noopLogger } from '@gugu/session-shared/logger';
import { createScope } from '@gugu/session-wire/util';
import { NodeExecutionContext } from '../../exec';
import type { AgentRunContext } from '../agent-run-context';
import {
  createPluginRegistry,
  definePlugin,
  registerPluginBehavior,
  type CLIAgentPluginProvider,
} from './index';
import type { AcpSpawnContext } from './capabilities/acp';
import { createLocalPluginFs } from './helpers/local-plugin-fs';
import { AgentPluginHost } from './plugin-host';

const provider = 'fixture-agent';
const home = '/fixture/home';
const unsupported = { kind: 'none', degraded: { code: 'unverified', reason: 'Fixture' } } as const;

function fixture() {
  const buildSpawn = vi.fn((context: AcpSpawnContext) => ({
    command: context.cli,
    args: ['adapter'],
    env: { SHARED: 'spawn', CAPTURED: context.env?.SHARED ?? '' },
  }));
  const buildHeadlessLoginCommand = vi.fn(() => ({ command: '/fixture/device-login', args: ['use-code'] }));
  const buildLoginCommand = vi.fn(() => null);
  const resolveProviderEnv = vi.fn(async () => ({ SHARED: 'provider', LOGIN_ROOT: 'provider' }));
  const definition = definePlugin(
    { id: provider, name: 'Fixture', description: 'Plugin host fixture', websiteUrl: 'https://example.invalid' },
    {
      acp: { kind: 'supported' },
      auth: {
        kind: 'supported',
        methods: [
          { kind: 'cli-login', id: 'device', name: 'Device', args: ['login'], headlessArgs: ['code'], env: { SHARED: 'method' } },
          { kind: 'cli-login', id: 'browser', name: 'Browser', args: ['browser-login'] },
        ],
      },
      hostDependency: { binaryNames: [provider], installCommands: {}, updates: { kind: 'none' } },
      prompt: { kind: 'none' },
      sessions: { kind: 'stateless' },
      trust: { kind: 'none' },
      sessionBundle: {
        surfaces: ['acp'],
        sessionpage: { acp: { identity: 'none', messageTransport: 'none' } },
        injectionMode: 'runtime',
        units: { mcp: unsupported, env: unsupported, model: unsupported, autonomy: unsupported, promptBlocks: unsupported },
        extension: unsupported,
        platform: { kind: 'unsupported', reason: 'Fixture' },
      },
    },
    { icon: { kind: 'svg', variants: [{ minSize: 16, light: '<svg/>' }] } },
  );
  const registry = createPluginRegistry<CLIAgentPluginProvider>();
  registry.register(registerPluginBehavior(definition, {
    acp: { buildSpawn, connect: () => { throw new Error('No connection in fixture'); } },
    auth: { checkStatus: async () => ({ kind: 'unknown' }), buildHeadlessLoginCommand, buildLoginCommand },
    sessionBundle: { materialize: () => { throw new Error('No materialization in fixture'); } },
  }));
  const scope = createScope({ label: 'plugin-host-test', logger: noopLogger });
  const host = new AgentPluginHost({
    scope,
    registry,
    exec: new NodeExecutionContext(),
    fs: createLocalPluginFs(home),
    homeDir: home,
    resolveProviderEnv,
  });
  const runContext: AgentRunContext = {
    cli: { kind: 'resolved', path: '/fixture/primary' },
    env: { SHARED: 'base' },
    pinnedEnv: {},
    configRootEnv: { LOGIN_ROOT: 'managed-history' },
    loginConfigRootEnv: { LOGIN_ROOT: 'sign-in' },
    extraArgs: [],
  };
  return { scope, host, runContext, buildSpawn, buildHeadlessLoginCommand, buildLoginCommand, resolveProviderEnv };
}

it('uses the headless override with the login root and method environment', async () => {
  const { scope, host, runContext, buildHeadlessLoginCommand, buildLoginCommand } = fixture();
  try {
    const result = await host.buildLoginCommand(provider, 'device', runContext, undefined, { headless: true });
    const env = expect.objectContaining({ LOGIN_ROOT: 'sign-in', SHARED: 'method' });
    expect(result).toEqual({ success: true, data: { command: '/fixture/device-login', args: ['use-code'], env } });
    expect(buildHeadlessLoginCommand).toHaveBeenCalledWith({ cli: '/fixture/primary', env }, 'device');
    expect(buildLoginCommand).not.toHaveBeenCalled();
  } finally {
    await scope.dispose();
  }
});

it('uses the declared local args when the override returns null and refuses browser-only headless login', async () => {
  const { scope, host, runContext, buildHeadlessLoginCommand } = fixture();
  try {
    expect(await host.buildLoginCommand(provider, 'browser', runContext)).toEqual({
      success: true,
      data: { command: '/fixture/primary', args: ['browser-login'], env: expect.objectContaining({ LOGIN_ROOT: 'sign-in' }) },
    });
    expect(await host.buildLoginCommand(provider, 'browser', runContext, undefined, { headless: true })).toEqual({
      success: false,
      error: { type: 'invalid-state', message: "Auth method 'browser' of provider 'fixture-agent' has no headless sign-in" },
    });
    expect(buildHeadlessLoginCommand).not.toHaveBeenCalled();
  } finally {
    await scope.dispose();
  }
});

it('passes ACP inputs to the selected program and layers the final launch environment', async () => {
  const { scope, host, runContext, buildSpawn, resolveProviderEnv } = fixture();
  try {
    const result = await host.buildAcpSpawn(provider, {
      cwd: '/fixture/project',
      runContext: {
        ...runContext,
        programs: { stored: '/fixture/stored' },
        connectionArgs: ['connection-arg'],
        acpAdapterEntry: '/fixture/adapter',
        cliVersion: '1.2.3',
        autoReviewAllowed: false,
        autoReviewReason: 'review-unavailable',
      },
      sessionProgram: 'stored',
      authProgram: 'primary',
      capabilitySpawnEnv: { SHARED: 'capability' },
      capabilitySpawnArgs: ['extra-capability'],
    });
    expect(buildSpawn).toHaveBeenCalledWith(expect.objectContaining({
      cli: '/fixture/stored',
      sessionProgram: 'stored',
      authProgram: 'primary',
      connectionArgs: ['connection-arg'],
      adapterEntry: '/fixture/adapter',
      capabilityEnv: { SHARED: 'capability' },
      capabilityArgs: ['extra-capability'],
    }));
    expect(resolveProviderEnv).toHaveBeenCalledAfter(buildSpawn);
    expect(result).toEqual({
      success: true,
      data: {
        command: '/fixture/stored',
        args: ['adapter'],
        cwd: '/fixture/project',
        cliVersion: '1.2.3',
        autoReviewAllowed: false,
        autoReviewReason: 'review-unavailable',
        env: expect.objectContaining({ SHARED: 'capability', LOGIN_ROOT: 'managed-history', CAPTURED: 'base' }),
      },
    });
  } finally {
    await scope.dispose();
  }
});

it('reports a missing store-specific program before building the ACP spawn', async () => {
  const { scope, host, runContext, buildSpawn, resolveProviderEnv } = fixture();
  try {
    expect(await host.buildAcpSpawn(provider, { cwd: '/fixture/project', runContext, sessionProgram: 'stored' })).toEqual({
      success: false,
      error: { type: 'cli-not-found', providerId: provider, message: "Required native-store program 'stored' is not installed" },
    });
    expect(buildSpawn).not.toHaveBeenCalled();
    expect(resolveProviderEnv).not.toHaveBeenCalled();
  } finally {
    await scope.dispose();
  }
});
