import type { SessionCommandDefinition } from '@gugu/session-core/acp';
import { readdir, readFile } from 'node:fs/promises';

export type IAcpBehaviorDiscover = NonNullable<
  import('@gugu/session-core/agents/plugins').IAcpBehavior['discoverCommands']
>;

/** 合并两张命令表:这一家自己报的排前、同名以它为准;补出来的只补它没有的名字。 */
export function mergeCommands(
  provider: readonly SessionCommandDefinition[],
  supplemental: readonly SessionCommandDefinition[] | undefined
): SessionCommandDefinition[] {
  if (!supplemental?.length) return [...provider];
  const taken = new Set(provider.map((command) => command.name));
  return [...provider, ...supplemental.filter((command) => !taken.has(command.name))];
}

/** `discoverCommands` 的只读文件口:缺席即空,❌ 不抛(少几条命令不该挡会话)。 */
export const discoveryFs = {
  async listDirs(dir: string): Promise<string[]> {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => entry.name);
    } catch {
      return [];
    }
  },
  async listFiles(dir: string): Promise<string[]> {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries.filter((entry) => entry.isFile() || entry.isSymbolicLink()).map((entry) => entry.name);
    } catch {
      return [];
    }
  },
  async readText(file: string): Promise<string | null> {
    try {
      return await readFile(file, 'utf8');
    } catch {
      return null;
    }
  },
};

export type IAcpBehaviorReadRules = NonNullable<
  import('@gugu/session-core/agents/plugins').IAcpBehavior['readRules']
>;
