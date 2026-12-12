import type { CanonicalHookEvent } from '@gugu/session-core/agents/plugins';
import { buildNestedJsonHookConfig, makeStdinHookCommand } from '@gugu/session-core/agents/plugins/helpers';
import { claudeShapedManagedHookEvents, parsePermissionRequestHookEvent } from '../../helpers/claude-shaped-hook-events';

const QODER_SETTINGS_PATH = '.qoder/settings.local.json';

function parseQoderHookEvent(eventType: string, body: Record<string, unknown>): CanonicalHookEvent {
  return parsePermissionRequestHookEvent('Qoder CLI', eventType, body);
}

export function buildQoderHookConfig() {
  return {
    ...buildNestedJsonHookConfig(
      QODER_SETTINGS_PATH,
      Object.entries(claudeShapedManagedHookEvents).map(([hookKey, event]) => ({ hookKey, command: makeStdinHookCommand(event) })),
      'user'
    ),
    parseHookEvent: parseQoderHookEvent,
  };
}
