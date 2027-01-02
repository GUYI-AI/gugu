import { composeAgentSpawnEnv, type AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import type { SessionCapabilityBundle } from '@gugu/session-core/agents/plugins';
import { agentShellEnvPassThrough, pluginRegistry } from '@gugu/session-plugins/agents';
import { expect, it } from 'vitest';
import { buildUserShellBaseEnv } from './childProcessEnv';

const denied = ['COPILOT_ALLOW_ALL', 'COPILOT_ASSISTED_APPROVAL'];
const kept = {
  COPILOT_CLI_TOKEN: 'synthetic-marker',
  OPENAI_BASE_URL: 'https://example.invalid',
  CUSTOM_ENV: 'ordinary-value',
};
const fixtureEnv = (keys: string[]) => Object.fromEntries(keys.map(key => [key, 'inert-fixture']));

it.each([
  ['login shell', { loginShellEnv: fixtureEnv(denied), processEnv: kept }],
  ['GUI process, case-insensitive names', { loginShellEnv: null, processEnv: { ...kept, ...fixtureEnv(denied.map(key => key.toLowerCase())) } }],
] as const)('excludes inherited Copilot approval settings from %s without removing supported env', (_source, input) => {
  expect(buildUserShellBaseEnv(input)).toEqual(kept);
  expect(agentShellEnvPassThrough()).toContain('COPILOT_CLI_TOKEN');
  expect(agentShellEnvPassThrough().filter(key => denied.includes(key.toUpperCase()))).toEqual([]);
});

it.each([
  ['edit', []],
  ['full-access', ['--allow-all-tools']],
] as const)('preserves the %s Copilot argv policy in the sanitized launch envelope', (permissionMode, tuiArgs) => {
  const provider = pluginRegistry.get('copilot')!;
  const cli = '/fixture/copilot';
  const cwd = '/fixture/project';
  const env = buildUserShellBaseEnv({ processEnv: { ...kept, ...fixtureEnv(denied) } });
  const runContext: AgentRunContext = {
    cli: { kind: 'resolved', path: cli },
    env, extraArgs: [], configRootEnv: {}, pinnedEnv: {},
  };
  const bundle: SessionCapabilityBundle = {
    env, mcpServers: [], model: null, autonomy: { permissionMode }, promptBlocks: {}, packages: [],
  };
  for (const surface of ['tui', 'acp'] as const) {
    const materialized = provider.behavior.sessionBundle!.materialize({ surface, lifecycle: 'fresh', cwd }, bundle);
    const launchEnv = composeAgentSpawnEnv(runContext, { hostInjections: [materialized.env] });
    expect(launchEnv).toMatchObject(kept);
    expect(Object.keys(launchEnv).map(key => key.toUpperCase()).filter(key => denied.includes(key))).toEqual([]);
    if (surface === 'tui') {
      expect(materialized.argsAppend).toEqual(tuiArgs);
      expect(provider.behavior.prompt!.buildCommand({ cli, model: '', permissionMode }).args).toEqual(['--no-ask-user', ...tuiArgs]);
    } else {
      expect(provider.behavior.acp!.buildSpawn({ cwd, cli, env: launchEnv, capabilityArgs: materialized.argsAppend }).args)
        .toEqual(['--acp', '--excluded-tools=ask_user']);
    }
  }
});
