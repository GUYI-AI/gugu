// @vitest-environment jsdom
import { buildSystemTaskEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope';
import { PASSWORD_RUN_RESULT_PREFIX, type PasswordRunResult } from '@gugu/core/shared/passwordBetaProtocol';
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_CONFIG, buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { expect, it } from 'vitest';
import { messageUnitDef, normalizeMessage } from './message.def';
import { passwordCardHeight } from './PasswordRequestCard';

const result: PasswordRunResult = { decision: 'rejected', request: { kind: 'run', requestId: 'r1', origin: 'https://api.example.test', agent: 'a', agentName: 'Agent',
  sessionTitle: 'Task', sessionId: 's', deviceId: 'd', expiresAt: 0, command: 'echo "$KEY"', cwd: '/work', secrets: [{ env: 'KEY', credential: 'Example' }] } };
// The message as the transcript holds it: a system task delivery, not a chat message.
const delivered = normalizeMessage({ kind: 'message', id: 'm', role: 'user', text: buildSystemTaskEnvelope({ messageId: '11111111-1111-4111-8111-111111111111', at: formatDeliveryTimestamp("2026-01-01T00:00:00Z"),
  content: `${PASSWORD_RUN_RESULT_PREFIX}${JSON.stringify(result)}\nThe command did not run.` }) } as ChatMessage);

it.each([true, false])('draws how a password_run ended as its card (conversation layout: %s)', (agentConversation) => {
  const ctx: MeasureCtx = { theme: buildChatTheme(DEFAULT_CONFIG, { preset: 'double', userGutter: 72, agentConversation }),
    caches: createChatCaches(), width: 480, isCollapsed: () => false, expanded: () => false };
  const card = passwordCardHeight(result.request);
  expect(messageUnitDef.measure(delivered, ctx, messageUnitDef.vars!)).toBe(card);
  expect(messageUnitDef.estimate!(delivered, ctx, messageUnitDef.vars!)).toBe(card);
});
