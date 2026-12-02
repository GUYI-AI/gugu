import type { CanonicalHookEvent } from '@gugu/session-core/agents/plugins';
import { buildNestedJsonHookConfig, makeStdinHookCommand } from '@gugu/session-core/agents/plugins/helpers';
import { parsePermissionRequestHookEvent } from '../../helpers/claude-shaped-hook-events';

const QODER_SETTINGS_PATH = '.qoder/settings.local.json';

function parseQoderHookEvent(eventType: string, body: Record<string, unknown>): CanonicalHookEvent {
  return parsePermissionRequestHookEvent('Qoder CLI', eventType, body);
}

export function buildQoderHookConfig() {
  return {
    ...buildNestedJsonHookConfig(
      QODER_SETTINGS_PATH,
      [
        { hookKey: 'SessionStart', command: makeStdinHookCommand('session') },
        { hookKey: 'UserPromptSubmit', command: makeStdinHookCommand('start') },
        { hookKey: 'PreToolUse', command: makeStdinHookCommand('start') },
        { hookKey: 'PostToolUse', command: makeStdinHookCommand('tool-use') },
        { hookKey: 'PostToolUseFailure', command: makeStdinHookCommand('error') },
        { hookKey: 'PermissionRequest', command: makeStdinHookCommand('notification') },
        { hookKey: 'Notification', command: makeStdinHookCommand('notification') },
        { hookKey: 'Stop', command: makeStdinHookCommand('stop') },
        { hookKey: 'SessionEnd', command: makeStdinHookCommand('stop') },
        { hookKey: 'StopFailure', command: makeStdinHookCommand('error') },
      ],
      'user'
    ),
    parseHookEvent: parseQoderHookEvent,
  };
}
