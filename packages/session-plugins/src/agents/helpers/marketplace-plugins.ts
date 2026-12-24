import type { AgentHomePluginDirectories } from '@gugu/session-core/agents/plugins';

/** Claude Code and Codex know a plugin as `<plugin>@<marketplace>` and keep it in `<marketplace>/<plugin>`. */
export const marketplacePluginDirectory: AgentHomePluginDirectories['at'] = (name) => {
  const [plugin, marketplace, ...rest] = name.split('@');
  return plugin && marketplace && !rest.length ? [marketplace, plugin] : null;
};
