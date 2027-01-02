import type { HookRegistration, PluginFs } from '@gugu/session-core/agents/plugins';
import {
  GUGU_HOOK_MARKER,
  buildNestedEntry,
  filterUserHooks,
  isJsonConfigParseError,
  makeDenyNativeAskCommand,
  makeStdinHookCommand,
  readJsonConfig,
  stripManagedJsonHooks,
  writeJsonConfig,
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

type Events = Record<string, unknown>;

function withoutGuguHooks(events: Events): Events {
  return Object.fromEntries(
    Object.entries(events).flatMap(([key, entries]) => {
      if (!Array.isArray(entries)) return [[key, entries]];
      const kept = filterUserHooks(entries);
      return kept.length ? [[key, kept]] : [];
    })
  );
}

/** hooks.json 去掉咕咕条目后的内容;旧版写进 `hooks` 包装里的那份一并摘掉。 */
function withoutGuguConfig({ hooks: wrapper, ...events }: Events): Events {
  const wrapped = withoutGuguHooks((wrapper ?? {}) as Events);
  return { ...withoutGuguHooks(events), ...(Object.keys(wrapped).length ? { hooks: wrapped } : {}) };
}

function hasAllManagedEntries(specs: ReturnType<typeof droidHookSpecs>, hooks: Events): boolean {
  return specs.every(({ hookKey, command, matcher }) => {
    const entries = Array.isArray(hooks[hookKey]) ? (hooks[hookKey] as unknown[]) : [];
    const managedEntry = JSON.stringify(buildNestedEntry(command, { matcher }));
    return entries.some((entry) => JSON.stringify(entry) === managedEntry);
  });
}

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
  const specs = droidHookSpecs(askTools);
  const installed = async (fs: PluginFs) =>
    hasAllManagedEntries(specs, await readJsonConfig(fs, DROID_HOOKS_PATH, 'user'));
  return {
    async readHooks(fs: PluginFs): Promise<HookRegistration[]> {
      return (await installed(fs)) ? [{ event: 'gugu', command: GUGU_HOOK_MARKER }] : [];
    },
    async writeHooks(fs: PluginFs, _hooks: HookRegistration[]): Promise<string[]> {
      const config = withoutGuguConfig(await readJsonConfig(fs, DROID_HOOKS_PATH, 'user'));
      for (const { hookKey, command, matcher } of specs) {
        const existing = Array.isArray(config[hookKey]) ? (config[hookKey] as unknown[]) : [];
        config[hookKey] = [...existing, buildNestedEntry(command, { matcher })];
      }
      // 主文件先落地,settings.json 清理再失败也丢不掉它(#4604 ③)。
      await writeJsonConfig(fs, DROID_HOOKS_PATH, config, 'user');
      await stripSettingsHooks(fs);
      return [DROID_HOOKS_PATH];
    },
    async deleteHooks(fs: PluginFs): Promise<void> {
      const config = await readJsonConfig(fs, DROID_HOOKS_PATH, 'user');
      const stripped = withoutGuguConfig(config);
      if (JSON.stringify(stripped) !== JSON.stringify(config)) {
        await writeJsonConfig(fs, DROID_HOOKS_PATH, stripped, 'user');
      }
      await stripSettingsHooks(fs);
    },
    getHooksInstalled: installed,
  };
}
