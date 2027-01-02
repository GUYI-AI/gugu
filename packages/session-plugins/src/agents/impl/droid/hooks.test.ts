import type { PluginFs } from '@gugu/session-core/agents/plugins';
import { describe, expect, it } from 'vitest';
import { buildDevinHookConfig } from '../devin/hooks';
import { buildDroidHookConfig } from './hooks';

function memoryFs(files: Record<string, string>): PluginFs {
  return {
    read: async (path) => files[path] ?? null,
    write: async (path, content) => { files[path] = content; },
    delete: async (path) => { delete files[path]; },
    exists: async (path) => path in files,
    list: async () => [],
  };
}

const user = { matcher: 'Execute', hooks: [{ type: 'command', command: 'echo mine' }] };
const oldGugu = { hooks: [{ type: 'command', command: 'curl "http://127.0.0.1:$GUGU_HOOK_PORT/hook"' }] };

describe('hook files whose events sit at the top level (droid, devin)', () => {
  it('writes devin events without a wrapper', async () => {
    const files: Record<string, string> = {};
    await buildDevinHookConfig(['ask_user_question']).writeHooks(memoryFs(files), [], { harnessVersion: '1.0.0' });
    expect(JSON.parse(files['.devin/hooks.v1.json']).PreToolUse[0].matcher).toBe('^(ask_user_question)$');
  });

  it('keys events at the top level and removes the wrapper earlier builds wrote', async () => {
    const files = { '.factory/hooks.json': JSON.stringify({ PreToolUse: [user], hooks: { Stop: [oldGugu] } }) };
    const hooks = buildDroidHookConfig(['AskUser']);
    await hooks.writeHooks(memoryFs(files), [], { harnessVersion: '1.44.1' });
    const written = JSON.parse(files['.factory/hooks.json']);
    expect(written.hooks).toBeUndefined();
    expect(written.PreToolUse[0]).toEqual(user);
    expect(written.PreToolUse[1].matcher).toBe('^(AskUser)$');
    expect(written.Stop).toHaveLength(1);
    expect(await hooks.getHooksInstalled(memoryFs(files))).toBe(true);

    await hooks.deleteHooks(memoryFs(files));
    expect(JSON.parse(files['.factory/hooks.json'])).toEqual({ PreToolUse: [user] });
  });

  it('leaves the user settings.json hooks where they are', async () => {
    const settings = JSON.stringify({ hooks: { PreToolUse: [user] } });
    const files: Record<string, string> = { '.factory/settings.json': settings };
    await buildDroidHookConfig(['AskUser']).writeHooks(memoryFs(files), [], { harnessVersion: '1.44.1' });
    expect(files['.factory/settings.json']).toBe(settings);
    expect(JSON.parse(files['.factory/hooks.json']).PreToolUse).toHaveLength(1);
  });
});
