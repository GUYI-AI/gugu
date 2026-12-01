import { describe, expect, it } from 'vitest';
import type { IExecutionContext } from '@gugu/session-core/exec';
import { resolveSessionRuntimeCompatible } from '@gugu/session-core/agents/plugins';
import { plugin } from './index';

/**
 * opencode 的 acp 版本闸,走真实的 descriptor 和真实的 versionLine。
 * 样例是 `<bin>/opencode --version` 的原样输出(2026-12-01 gpu2 上 npm 真装实测):
 * - `opencode-ai` 1.19.6:`1.19.6`
 * - `@opencode/cli` 2.4.3(OpenCode v2,从 2.0.0 起就是这个格式;2.0.0 实测 `opencode v2.0.0`):`opencode v2.4.3`
 * v2 读得出版本,但咕咕还不支持它(见 session-bundle.ts 的 OPENCODE_V2_UNSUPPORTED):在版本闸就拦下。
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
  ])('%s: refused before any session starts, saying what to install', async (_label, stdout, version) => {
    const refused = probe(stdout);
    await expect(refused).rejects.toMatchObject({ code: 'runtime-version-unsupported', installedVersion: version });
    await expect(refused).rejects.toThrow(/does not support harness runtime 2\.0\.0 or newer; found .*npm uninstall -g @opencode\/cli.*npm install -g opencode-ai/);
  });

  it('the terminal leg refuses v2 the same way', async () => {
    await expect(resolveSessionRuntimeCompatible({
      providerId: 'opencode',
      surface: 'tui',
      descriptor: plugin.capabilities.sessionBundle,
      executable: '/usr/local/bin/opencode',
      versionLine: plugin.capabilities.hostDependency.versionLine,
      executionContext: contextPrinting('opencode v2.4.3\n'),
    })).rejects.toMatchObject({ code: 'runtime-version-unsupported', installedVersion: '2.4.3' });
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
});
