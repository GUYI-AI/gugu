import type { PluginFs } from '@gugu/session-core/agents/plugins';
import { describe, expect, it } from 'vitest';
import { buildAntigravityHookConfig } from './hooks';

async function written(platform: NodeJS.Platform) {
  const files: Record<string, string> = {};
  const fs: PluginFs = {
    read: async (path) => files[path] ?? null,
    write: async (path, content) => { files[path] = content; },
    delete: async () => {}, exists: async () => false, list: async () => [],
  };
  await buildAntigravityHookConfig(['ask_question'], platform).writeHooks(fs);
  return JSON.parse(files['.gemini/config/hooks.json'])['gugu-task-status'];
}

describe('antigravity hooks per platform', () => {
  it('uses PowerShell on Windows, where there is no /bin/sh, and writes no terminal status events', async () => {
    const group = await written('win32');
    expect(Object.keys(group)).toEqual(['PreToolUse']);
    expect(group.PreToolUse[0].hooks[0].command).toMatch(/^powershell\.exe .*GUGU_NO_NATIVE_ASK.*deny/);
  });

  it('keeps the shell form and the status events elsewhere', async () => {
    const group = await written('linux');
    expect(Object.keys(group).sort()).toEqual(['PreInvocation', 'PreToolUse', 'Stop']);
    expect(group.PreToolUse[0].hooks[0].command).toMatch(/^\/bin\/sh -c /);
  });
});
