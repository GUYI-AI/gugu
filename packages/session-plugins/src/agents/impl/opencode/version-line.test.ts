import { describe, expect, it } from 'vitest';
import type { IExecutionContext } from '@gugu/session-core/exec';
import { resolveSessionRuntimeCompatible } from '@gugu/session-core/agents/plugins';
import { plugin } from './index';

/**
 * opencode 的 acp 版本闸,走真实的 descriptor 和真实的 versionLine。
 * 样例是 `<bin>/opencode --version` 的原样输出(2026-12-01 gpu2 上 npm 真装实测):
 * - `opencode-ai` 1.19.6:`1.19.6`
 * - `@opencode/cli` 2.4.3(OpenCode v2,从 2.0.0 起就是这个格式;2.0.0 实测 `opencode v2.0.0`):`opencode v2.4.3`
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
    ['@opencode/cli 2.4.3', 'opencode v2.4.3\n', '2.4.3'],
    ['@opencode/cli 2.0.0', 'opencode v2.0.0\n', '2.0.0'],
    ['v-prefixed', 'v2.4.3\r\n', '2.4.3'],
    ['name without v', 'opencode 2.4.3', '2.4.3'],
  ])('%s: reads the version', async (_label, stdout, version) => {
    await expect(probe(stdout)).resolves.toMatchObject({ harnessVersion: version });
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
