import type { CanonicalHookEvent } from '@gugu/session-core/agents/plugins';
import { buildNestedJsonHookConfig, defaultHookEventParser, makeStdinHookCommand } from '@gugu/session-core/agents/plugins/helpers';

/**
 * Claude 同形 hook payload 的共用解析 —— 几家(claude / qwen / codebuddy / qoder)的事件名与字段同形,
 * 这里只放逐字相同的那几段;各家自己的分支(等人、Stop 的后台任务、登录失效……)仍在各家 hooks.ts。
 */

export const claudeShapedManagedHookEvents = {
  SessionStart: 'session',
  UserPromptSubmit: 'start',
  PreToolUse: 'start',
  PostToolUse: 'tool-use',
  PostToolUseFailure: 'error',
  PermissionRequest: 'notification',
  Notification: 'notification',
  Stop: 'stop',
  SessionEnd: 'stop',
  StopFailure: 'error',
} as const;

/**
 * `StopFailure` 代替 Stop 到达:失败类别与细节进 `message`,成为 error 的原因。
 * `error` 由调用方先验过(各家报错串带自己的名字),这里只拼形状。
 */
export function stopFailureEvent(error: string, body: Record<string, unknown>): CanonicalHookEvent {
  const details = typeof body.error_details === 'string' && body.error_details ? body.error_details : undefined;
  const lam = body.last_assistant_message;
  return {
    kind: 'status',
    type: 'error',
    message: details ? `${error}: ${details}` : error,
    lastAssistantMessage: typeof lam === 'string' ? lam : undefined,
  };
}

/**
 * `PermissionRequest` 以 `notification` 事件到达 = 等批准;其余一律走默认解析。
 * `productName` 只进 payload 没带 `message` 时兜底的那句话。
 */
export function parsePermissionRequestHookEvent(
  productName: string,
  eventType: string,
  body: Record<string, unknown>
): CanonicalHookEvent {
  if (eventType === 'notification' && body.hook_event_name === 'PermissionRequest') {
    return {
      kind: 'status',
      type: 'notification',
      notificationType: 'permission_prompt',
      title: 'Permission Required',
      message:
        typeof body.message === 'string'
          ? body.message
          : typeof body.tool_name === 'string'
            ? `${productName} is requesting permission to use ${body.tool_name}.`
            : undefined,
    };
  }
  return defaultHookEventParser(eventType, body);
}

/** The whole hook config of a harness that only adds its settings file and its name to the shared events. */
export function buildClaudeShapedHookConfig(settingsPath: string, productName: string) {
  return {
    ...buildNestedJsonHookConfig(
      settingsPath,
      Object.entries(claudeShapedManagedHookEvents).map(([hookKey, event]) => ({ hookKey, command: makeStdinHookCommand(event) })),
      'user'
    ),
    parseHookEvent: (eventType: string, body: Record<string, unknown>) => parsePermissionRequestHookEvent(productName, eventType, body),
  };
}
