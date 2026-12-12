// @vitest-environment jsdom
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_CONFIG, buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';
import { USER_PREVIEW_MAX_H } from '@session-chat/components/engine/row-metrics';
import type { ChatMessage } from '@session-chat/model';
import { expect, it, vi } from 'vitest';
import { conversationMessageHeight } from './ConversationMessage';
import { CONVERSATION_EXPAND_H, conversationBubbleKey } from './conversation-body';
import { messageUnitDef } from './message.def';

vi.mock('../readable-label', async (original) => ({
  ...await original<typeof import('../readable-label')>(),
  conversationLabel: (text: string, _ctx: MeasureCtx, _width: number, size: number, lineHeight: number) => ({
    text, width: text.length * 8, height: lineHeight, size, lineHeight,
  }),
}));

function context(): MeasureCtx {
  return {
    theme: buildChatTheme(DEFAULT_CONFIG, { preset: 'double', userGutter: 72, agentConversation: true }),
    caches: createChatCaches(), width: 480, isCollapsed: () => false, expanded: () => false,
  };
}

const message: ChatMessage = {
  kind: 'message', id: 'reply', role: 'assistant', text: 'A long reply. '.repeat(80),
  conversationPart: 'body', conversationTail: true,
};
const measure = (item: ChatMessage, ctx: MeasureCtx) => conversationMessageHeight(item, ctx, messageUnitDef.vars!,
  (_item, bodyCtx, vars) => bodyCtx.expandedId === item.id ? 1_000 : Math.min(1_000, vars.collapsedMaxH));

it('reserves the expand control only while an older reply is folded', () => {
  const ctx = context();
  const ownerMessage = { ...message, role: 'user' as const };
  expect(measure(ownerMessage, ctx)).toBe(USER_PREVIEW_MAX_H + CONVERSATION_EXPAND_H);
  expect(measure(message, ctx)).toBeGreaterThan(measure(ownerMessage, ctx));
  expect(measure(message, ctx)).toBeLessThan(1_000);
  expect(measure(message, { ...ctx, latestConversationMessageId: message.id })).toBe(1_000);
  expect(measure(message, { ...ctx, expanded: (key) => key === conversationBubbleKey(message) })).toBe(1_000);
  expect(measure({ ...message, conversationFull: true }, ctx)).toBe(1_000);
});

it('keeps a short reply the same height when it becomes the latest', () => {
  const short = { ...message, text: 'Done.' };
  const ctx = context();
  expect(measure(short, ctx)).toBe(1_000);
  expect(measure(short, { ...ctx, latestConversationMessageId: short.id })).toBe(1_000);
});
