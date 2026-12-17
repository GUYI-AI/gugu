import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { noopLogger } from '@gugu/session-shared/logger';
import { createScope } from '@gugu/session-wire/util';
import { NodeExecutionContext } from '@gugu/session-core/exec';
import type { AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import { AgentPluginHost, createPluginRegistry, type CLIAgentPluginProvider, type PluginFs } from '@gugu/session-core/agents/plugins';
import { statusFromV2AuthList } from './auth';
import { provider } from './index';

const V2_PLAN_UNREADABLE = 'OpenCode 2.x 把登录存在它自己的数据库里，咕咕读不出这一版用的是哪种套餐。';

// The subscription reading gets the CLI version from the session-start gate, which runs `<cli> --version` itself, so
// the CLI is a real script printing what OpenCode prints (2.4.3: `opencode v2.4.3`; 1.19.6: `1.19.6`, gpu2 2026-12-01).
async function cliPrinting(dir: string, name: string, version: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, `#!/bin/sh\necho '${version}'\n`);
  await chmod(path, 0o755);
  return path;
}

it.skipIf(process.platform === 'win32')('says why an OpenCode 2.x plan cannot be read when the old auth file is missing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'opencode-subscription-'));
  const registry = createPluginRegistry<CLIAgentPluginProvider>();
  registry.register(provider);
  const scope = createScope({ label: 'opencode-subscription-test', logger: noopLogger });
  let authJson: string | null = null;
  const fs = {
    read: async (path: string) => path === '.local/share/opencode/auth.json' ? authJson : null,
  } as PluginFs;
  const host = new AgentPluginHost({ scope, registry, exec: new NodeExecutionContext(), fs, homeDir: '/synthetic/home' });
  const contextFor = (path: string): AgentRunContext => ({ cli: { kind: 'resolved', path }, env: {}, configRootEnv: {}, pinnedEnv: {}, extraArgs: [] });
  const v2 = contextFor(await cliPrinting(dir, 'opencode-v2', 'opencode v2.4.3'));
  const v1 = contextFor(await cliPrinting(dir, 'opencode-v1', '1.19.6'));
  // OpenCode 2.4.3 standalone output from an isolated synthetic provider; no real credential data.
  const signedIn = statusFromV2AuthList('Cedar Fixture  Cedar Fixture               stored\n');
  const signedOut = statusFromV2AuthList('No authenticated integrations\n');
  expect(signedIn).toEqual({ kind: 'authenticated' });
  try {
    expect(await host.readSubscription('opencode', v2, signedIn)).toEqual({ success: true, data: { payer: 'unknown', message: V2_PLAN_UNREADABLE } });
    expect(await host.readSubscription('opencode', v2, signedOut)).toEqual({ success: true, data: { payer: 'not-signed-in' } });
    expect(await host.readSubscription('opencode', v1, signedIn)).toEqual({ success: true, data: { payer: 'unknown' } });
    authJson = '{"opencode-go":{"type":"api"}}';
    expect(await host.readSubscription('opencode', v1, signedIn)).toEqual({
      success: true, data: { payer: 'subscription', plan: 'OpenCode Go', tierUnknown: true, via: ['OpenCode Go'] },
    });
  } finally {
    await scope.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
