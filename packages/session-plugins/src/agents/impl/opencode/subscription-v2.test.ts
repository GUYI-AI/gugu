import { expect, it } from 'vitest';
import { noopLogger } from '@gugu/session-shared/logger';
import { createScope } from '@gugu/session-wire/util';
import { NodeExecutionContext } from '@gugu/session-core/exec';
import type { AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import { AgentPluginHost, createPluginRegistry, type CLIAgentPluginProvider, type PluginFs } from '@gugu/session-core/agents/plugins';
import { statusFromV2AuthList } from './auth';
import { provider } from './index';

it('does not override the native OpenCode 2.x sign-in reading when the old auth file is missing', async () => {
  const registry = createPluginRegistry<CLIAgentPluginProvider>();
  registry.register(provider);
  const scope = createScope({ label: 'opencode-subscription-test', logger: noopLogger });
  let authJson: string | null = null;
  const fs = {
    read: async (path: string) => path === '.local/share/opencode/auth.json' ? authJson : null,
  } as PluginFs;
  const host = new AgentPluginHost({ scope, registry, exec: new NodeExecutionContext(), fs, homeDir: '/synthetic/home' });
  const context: AgentRunContext = { cli: { kind: 'resolved', path: '/synthetic/bin/opencode' }, cliVersion: '2.4.3', env: {}, configRootEnv: {}, pinnedEnv: {}, extraArgs: [] };
  // OpenCode 2.4.3 standalone output from an isolated synthetic provider; no real credential data.
  const signedIn = statusFromV2AuthList('Cedar Fixture  Cedar Fixture               stored\n');
  const signedOut = statusFromV2AuthList('No authenticated integrations\n');
  expect(signedIn).toEqual({ kind: 'authenticated' });
  try {
    expect(await host.readSubscription('opencode', context, signedIn)).toEqual({
      success: true, data: { payer: 'unknown', message: 'OpenCode 2.x 把登录存在它自己的数据库里，咕咕读不出这一版用的是哪种套餐。' },
    });
    expect(await host.readSubscription('opencode', context, signedOut)).toEqual({ success: true, data: { payer: 'not-signed-in' } });
    authJson = '{"opencode-go":{"type":"api"}}';
    expect(await host.readSubscription('opencode', { ...context, cliVersion: '1.19.6' }, signedIn)).toEqual({
      success: true, data: { payer: 'subscription', plan: 'OpenCode Go', tierUnknown: true, via: ['OpenCode Go'] },
    });
  } finally {
    await scope.dispose();
  }
});
