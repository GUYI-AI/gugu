import { describe, expect, it } from 'vitest';
import type { IExecutionContext } from '@gugu/session-core/exec';
import { resolveSessionRuntimeCompatible } from '@gugu/session-core/agents/plugins';
import { plugin, provider } from './index';

/**
 * opencode 的 acp 版本闸,走真实的 descriptor 和真实的 versionLine。
 * 样例是 `<bin>/opencode --version` 的原样输出(2026-12-01 gpu2 上 npm 真装实测):
 * - `opencode-ai` 1.19.6:`1.19.6`
 * - `@opencode/cli` 2.4.3(OpenCode v2,从 2.0.0 起就是这个格式;2.0.0 实测 `opencode v2.0.0`):`opencode v2.4.3`
 * v2 的聊天(ACP)腿放行;终端腿还不支持(见 session-bundle.ts 的 OPENCODE_V2_TERMINAL_UNSUPPORTED),在版本闸就拦下。
 */
function contextPrinting(stdout: string): IExecutionContext {
  return {
    supportsLocalSpawn: true,
    realpath: async (path: string) => path,
    exec: async () => ({ stdout, stderr: '' }) as never,
    execStreaming: async () => {},
    dispose: () => {},
  } as unknown as IExecutionContext;
}

function probe(stdout: string) {
  return resolveSessionRuntimeCompatible({
    providerId: 'opencode',
    surface: 'acp',
    descriptor: plugin.capabilities.sessionBundle,
    executable: 'C:\\Users\\u\\AppData\\Roaming\\npm\\opencode.cmd',
    versionLine: plugin.capabilities.hostDependency.versionLine,
    executionContext: contextPrinting(stdout),
  });
}

describe('opencode --version', () => {
  it.each([
    ['opencode-ai 1.19.6', '1.19.6\n', '1.19.6'],
    ['v-prefixed', 'v1.19.6\r\n', '1.19.6'],
    ['name without v', 'opencode 1.19.6', '1.19.6'],
  ])('%s: reads the version and starts', async (_label, stdout, version) => {
    await expect(probe(stdout)).resolves.toMatchObject({ harnessVersion: version });
  });

  it.each([
    ['@opencode/cli 2.4.3', 'opencode v2.4.3\n', '2.4.3'],
    ['@opencode/cli 2.0.0', 'opencode v2.0.0\n', '2.0.0'],
  ])('%s: the chat (ACP) leg starts it', async (_label, stdout, version) => {
    await expect(probe(stdout)).resolves.toMatchObject({ harnessVersion: version });
  });

  it('the terminal leg refuses v2, naming the hint the renderer shows', async () => {
    const refused = resolveSessionRuntimeCompatible({
      providerId: 'opencode',
      surface: 'tui',
      descriptor: plugin.capabilities.sessionBundle,
      executable: '/usr/local/bin/opencode',
      versionLine: plugin.capabilities.hostDependency.versionLine,
      executionContext: contextPrinting('opencode v2.4.3\n'),
    });
    await expect(refused).rejects.toMatchObject({ code: 'runtime-version-unsupported', installedVersion: '2.4.3' });
    await expect(refused).rejects.toThrow(/does not support harness runtime 2\.0\.0 or newer; found .*hint: sessionError\.opencodeTerminalUnsupported/);
  });

  it('a readable version below the floor is still refused', async () => {
    await expect(probe('opencode v1.17.0\n')).rejects.toMatchObject({
      code: 'runtime-version-unsupported',
      installedVersion: '1.17.0',
    });
  });

  it('two version lines: does not guess which one is opencode', async () => {
    // 包装器也打一行同样的版本行:两行都像 ⇒ 不挑,版本读作未知(闸照常放行,见 session-runtime-compatibility)。
    await expect(probe('opencode v2.4.3\nopencode v1.17.0\n')).resolves.toMatchObject({ harnessVersion: null });
  });

  it('its terminal sign-in says it does not run on 2.x, and what to run instead', () => {
    const auth = plugin.capabilities.auth;
    const login = auth.kind === 'supported' ? auth.methods.find((method) => method.kind === 'cli-login') : undefined;
    expect(login).toMatchObject({ unsupportedFrom: '2.0.0', manualArgs: ['auth', 'login'] });
  });

  it('explains 1.x refusing a database 2.x created, and nothing else', () => {
    const explain = provider.behavior.acp!.explainError!;
    const exited = (stderrTail: string) => ({ name: 'Error', message: 'ACP agent process exited before initialize completed', data: { exitCode: 1, stderrTail } });
    expect(explain(exited('Error: Database is not empty and has no session table'))).toEqual({ key: 'chat.opencodeDatabaseFrom2x' });
    expect(explain(exited('some other failure'))).toBeUndefined();
  });
});
