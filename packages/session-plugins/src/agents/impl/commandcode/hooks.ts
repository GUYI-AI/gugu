import {
  buildNestedJsonHookConfig,
  makeDenyNativeAskCommand,
  makeStdinHookCommand,
} from '@gugu/session-core/agents/plugins/helpers';

const COMMANDCODE_SETTINGS_PATH = '.commandcode/settings.json';

export function buildCommandCodeHookConfig(askTools: readonly string[]) {
  return buildNestedJsonHookConfig(
    COMMANDCODE_SETTINGS_PATH,
    [
      { hookKey: 'PreToolUse', matcher: `^(${askTools.join('|')})$`, command: makeDenyNativeAskCommand() },
      { hookKey: 'Stop', command: makeStdinHookCommand('session') },
      { hookKey: 'Stop', command: makeStdinHookCommand('stop') },
    ],
    'user'
  );
}
