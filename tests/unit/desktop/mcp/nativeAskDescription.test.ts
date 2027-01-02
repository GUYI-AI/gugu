import { SESSION_TOOL_DEFS } from '../../../../apps/desktop/shared/mcp/gugu-session-tool';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { describe, expect, it } from 'vitest';

describe('a harness whose question tool cannot be turned off', () => {
  const blocked = pluginRegistry.getAll().filter((plugin) =>
    Object.values(plugin.capabilities.sessionBundle.nativeAsk ?? {}).some((control) => control.kind === 'upstream-blocked'));

  it.each(blocked.map((plugin) => plugin.metadata.name))('%s is named in the session_ask_user description', (name) => {
    expect(SESSION_TOOL_DEFS.find((tool) => tool.name === 'session_ask_user')!.description).toContain(name);
  });
});
