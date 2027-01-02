import type { PluginFs } from '@gugu/session-core/agents/plugins';
import {
  buildNestedJsonHookConfig,
  isJsonConfigParseError,
  makeDenyNativeAskCommand,
  makeStdinHookCommand,
  stripManagedJsonHooks,
} from '@gugu/session-core/agents/plugins/helpers';

// `.factory/hooks.json` 的事件直接放在顶层;`{"hooks": {...}}` 这层包装只属于 settings.json,放进
// hooks.json 会被 droid 整段忽略(1.44.1 实跑)。文件里没有 gugu 归属标记 ⇒ 按用户文件处置(#4604)。
// settings.json 是用户文件,droid 自己会读;咕咕只从里面摘掉自己的条目。
const DROID_HOOKS_PATH = '.factory/hooks.json';
const DROID_SETTINGS_PATH = '.factory/settings.json';
const droidHookSpecs = (askTools: readonly string[]) => [
  { hookKey: 'PreToolUse', matcher: `^(${askTools.join('|')})$`, command: makeDenyNativeAskCommand() },
  { hookKey: 'UserPromptSubmit', command: makeStdinHookCommand('start') },
  { hookKey: 'Notification', command: makeStdinHookCommand('notification') },
  { hookKey: 'Stop', command: makeStdinHookCommand('stop') },
  { hookKey: 'SessionStart', command: makeStdinHookCommand('session') },
];

// settings.json 只做清理,解析失败不许阻断 hooks.json 的写(#4604 ③),也不许覆盖它。只咽下
// 「配置语法错」这一类,别的错照旧上抛。
async function stripSettingsHooks(fs: PluginFs): Promise<void> {
  try {
    await stripManagedJsonHooks(fs, DROID_SETTINGS_PATH, 'user');
  } catch (error) {
    if (!isJsonConfigParseError(error)) throw error;
  }
}

export function buildDroidHookConfig(askTools: readonly string[]) {
  const file = buildNestedJsonHookConfig(DROID_HOOKS_PATH, droidHookSpecs(askTools), 'user', { eventsAtTop: true });
  return {
    ...file,
    async writeHooks(...[fs, hooks, runtime]: Parameters<typeof file.writeHooks>): Promise<string[]> {
      // 主文件先落地,settings.json 清理再失败也丢不掉它(#4604 ③)。
      const written = await file.writeHooks(fs, hooks, runtime);
      await stripSettingsHooks(fs);
      return written;
    },
    async deleteHooks(fs: PluginFs): Promise<void> {
      await file.deleteHooks(fs);
      await stripSettingsHooks(fs);
    },
  };
}
