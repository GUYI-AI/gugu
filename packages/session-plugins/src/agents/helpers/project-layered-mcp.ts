import type { IMcpBehavior, McpScopedServers } from '@gugu/session-core/agents/plugins';

/**
 * 「全局一层 + 每个目录一份同方言的项目文件」的作用域读法(codex、opencode)。
 *
 * 项目那份按名字**合并到字段**、项目的键胜:项目里只写 `enabled: false` 也是把全局那台关掉。
 * 一台都没有的目录不进结果。其余能力(`readServers` / 写 / 删)原样是全局那一层的。
 */
export function projectLayeredMcpAdapter(global: IMcpBehavior, project: IMcpBehavior): IMcpBehavior {
  return {
    ...global,
    async readScopedServers(fs, dirs) {
      const byName = new Map((await global.readServers(fs)).map((reg) => [reg.name, reg]));
      const scoped: McpScopedServers[] = [];
      for (const { dir, fs: dirFs } of dirs) {
        const servers = (await project.readServers(dirFs)).map((reg) => ({ ...byName.get(reg.name), ...reg }));
        if (servers.length > 0) scoped.push({ kind: 'project', dir, servers });
      }
      return scoped;
    },
  };
}
