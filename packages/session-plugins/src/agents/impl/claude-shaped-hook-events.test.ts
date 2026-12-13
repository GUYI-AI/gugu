import { defaultHookEventParser } from '@gugu/session-core/agents/plugins/helpers';
import { describe, expect, it } from 'vitest';
import { buildClaudeHookConfig } from './claude/hooks';
import { buildCodebuddyHookConfig } from './codebuddy/hooks';
import { buildQoderHookConfig } from './qoder/hooks';
import { buildQwenHookConfig } from './qwen/hooks';

/**
 * Pins the two Claude-shaped hook payloads that several harnesses parse the same way:
 *  - `StopFailure` (claude, qwen): failure category + details become the error's `message`;
 *  - `PermissionRequest` delivered as a `notification` event (codebuddy, qoder).
 * Exact values, key order and error text are asserted, so folding the copies into one cannot drift.
 */
const parse = {
  claude: buildClaudeHookConfig().parseHookEvent,
  qwen: buildQwenHookConfig().parseHookEvent,
  codebuddy: buildCodebuddyHookConfig().parseHookEvent,
  qoder: buildQoderHookConfig().parseHookEvent,
};

describe.each(['claude', 'qwen'] as const)('%s StopFailure (error event)', (harness) => {
  it('joins the category and its details into the message, keeping the last assistant message', () => {
    const event = parse[harness]('error', {
      error: 'rate_limit',
      error_details: 'too many requests',
      last_assistant_message: 'half an answer',
    });
    expect(event).toStrictEqual({
      kind: 'status',
      type: 'error',
      message: 'rate_limit: too many requests',
      lastAssistantMessage: 'half an answer',
    });
    expect(Object.keys(event)).toEqual(['kind', 'type', 'message', 'lastAssistantMessage']);
  });

  it('uses the bare category when details are empty or not a string, and keeps the key when there is no message', () => {
    for (const error_details of ['', 42, undefined]) {
      const event = parse[harness]('error', { error: 'server_error', error_details, last_assistant_message: 7 });
      expect(event).toStrictEqual({
        kind: 'status',
        type: 'error',
        message: 'server_error',
        lastAssistantMessage: undefined,
      });
      expect(Object.keys(event)).toEqual(['kind', 'type', 'message', 'lastAssistantMessage']);
    }
  });

  it('throws its own harness-named error when the category is missing or empty', () => {
    expect(() => parse[harness]('error', { error_details: 'x' })).toThrow(
      new Error(`${harness} StopFailure hook carries no error`),
    );
    expect(() => parse[harness]('error', { error: '' })).toThrow(new Error(`${harness} StopFailure hook carries no error`));
  });
});

describe('claude StopFailure sign-in flag', () => {
  it('marks authentication_failed as sign-in required on top of the shared shape', () => {
    expect(parse.claude('error', { error: 'authentication_failed', error_details: 'expired' })).toStrictEqual({
      kind: 'status',
      type: 'error',
      message: 'authentication_failed: expired',
      lastAssistantMessage: undefined,
      signInRequired: true,
    });
  });
});

it('keeps the Claude subscription-window refusal alongside the generic HTTP diagnostic', () => {
  expect(parse.claude('error', {
    error: 'rate_limit',
    error_details: 'HTTP 429 Too Many Requests',
    last_assistant_message: "You've hit your 5-hour limit",
  })).toMatchObject({ message: "rate_limit: HTTP 429 Too Many Requests\nYou've hit your 5-hour limit" });
});

describe.each([
  ['codebuddy', 'CodeBuddy'],
  ['qoder', 'Qoder CLI'],
] as const)('%s PermissionRequest notification', (harness, productName) => {
  const keys = ['kind', 'type', 'notificationType', 'title', 'message'];

  it('prefers the payload message', () => {
    const event = parse[harness]('notification', { hook_event_name: 'PermissionRequest', message: 'Allow Bash?', tool_name: 'Bash' });
    expect(event).toStrictEqual({
      kind: 'status',
      type: 'notification',
      notificationType: 'permission_prompt',
      title: 'Permission Required',
      message: 'Allow Bash?',
    });
    expect(Object.keys(event)).toEqual(keys);
  });

  it('falls back to a product-named sentence built from the tool name', () => {
    const event = parse[harness]('notification', { hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
    expect(event).toStrictEqual({
      kind: 'status',
      type: 'notification',
      notificationType: 'permission_prompt',
      title: 'Permission Required',
      message: `${productName} is requesting permission to use Bash.`,
    });
  });

  it('keeps an undefined message when neither field is a string', () => {
    const event = parse[harness]('notification', { hook_event_name: 'PermissionRequest', message: 1, tool_name: 2 });
    expect(event).toStrictEqual({
      kind: 'status',
      type: 'notification',
      notificationType: 'permission_prompt',
      title: 'Permission Required',
      message: undefined,
    });
    expect(Object.keys(event)).toEqual(keys);
  });

  it('hands every other event to the default parser', () => {
    const cases: [string, Record<string, unknown>][] = [
      ['notification', { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'idle' }],
      ['stop', { hook_event_name: 'PermissionRequest', last_assistant_message: 'done' }],
      ['session', { session_id: 'abc' }],
      ['error', { hook_event_name: 'StopFailure', error: 'x' }],
    ];
    for (const [eventType, body] of cases) {
      expect(parse[harness](eventType, body)).toStrictEqual(defaultHookEventParser(eventType, body));
    }
  });
});
