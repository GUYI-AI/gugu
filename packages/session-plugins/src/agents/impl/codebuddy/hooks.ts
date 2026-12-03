import type { CanonicalHookEvent } from '@gugu/session-core/agents/plugins';
import { buildNestedJsonHookConfig, makeStdinHookCommand } from '@gugu/session-core/agents/plugins/helpers';
import { claudeShapedManagedHookEvents, parsePermissionRequestHookEvent } from '../../helpers/claude-shaped-hook-events';

/**
 * 工作区本地设置 —— CodeBuddy 的 `PROJECT_LOCAL` 那一层(`dist/codebuddy.js` 里
 * `Added "…" to excluded commands in .codebuddy/settings.local.json`),与 Claude 的
 * `.claude/settings.local.json` 同形:用户的主配置 `~/.codebuddy/settings.json` 一个字不碰。
 */
const CODEBUDDY_SETTINGS_PATH = '.codebuddy/settings.local.json';

function parseCodebuddyHookEvent(eventType: string, body: Record<string, unknown>): CanonicalHookEvent {
  return parsePermissionRequestHookEvent('CodeBuddy', eventType, body);
}

/**
 * 事件名与 payload 都是 Claude 同形(官方 https://www.codebuddy.ai/docs/cli/hooks 的 14 种事件)。
 * ACP 模式下实测触发了 SessionStart / UserPromptSubmit / PreToolUse / PermissionRequest /
 * PostToolUse / Notification / Stop,payload 带 `hook_event_name`、`session_id`、`transcript_path`、
 * `tool_name`(2026-10-19 实测录下的 hooks.log)。
 */
export function buildCodebuddyHookConfig() {
  return {
    ...buildNestedJsonHookConfig(
      CODEBUDDY_SETTINGS_PATH,
      Object.entries(claudeShapedManagedHookEvents).map(([hookKey, event]) => ({ hookKey, command: makeStdinHookCommand(event) })),
      'user'
    ),
    parseHookEvent: parseCodebuddyHookEvent,
  };
}
