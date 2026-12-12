// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_CONFIG, buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { conversationHeaderLayout } from './conversation-header-layout';

vi.mock('../readable-label', async (importOriginal) => ({
  ...await importOriginal<typeof import('../readable-label')>(),
  conversationLabel: (text: string, _ctx: MeasureCtx, _width: number, size: number, lineHeight: number) => ({
    text, width: text.length * 8, height: lineHeight, size, lineHeight,
  }),
}));

function measureCtx(width: number, phone = false): MeasureCtx {
  return {
    theme: buildChatTheme(DEFAULT_CONFIG, { preset: 'double', userGutter: 72, agentConversation: true, phone }),
    caches: createChatCaches(),
    width,
    isCollapsed: () => false,
    expanded: () => false,
  };
}

const reply = { itemId: 'quoted', text: 'Previous message' };

it.each([
  { width: 200, wrap: false, processContextWidth: 74, nameWidth: 80, height: 28, gap: 8 },
  { width: 100, wrap: true, processContextWidth: 62, nameWidth: 80, height: 46, gap: 8 },
  { width: 60, wrap: true, processContextWidth: 40, nameWidth: 60, height: 46, gap: 0 },
])('places the process and reply beside or below the sender at $width px', ({ width, wrap, processContextWidth, nameWidth, height, gap }) => {
  const message: ChatMessage = {
    kind: 'message', id: 'answer', role: 'assistant', text: 'Reply',
    sentChat: 'chat', conversationReply: reply, conversationProcess: { id: 'process' },
  };

  expect(conversationHeaderLayout(message, measureCtx(width), 'Long Agent')).toMatchObject({
    name: { text: 'Long Agent', width: 80 }, nameWidth, wrap, gap,
    processCtx: { width: processContextWidth }, processWidth: 40, height, referenceInBubble: false,
  });
});

it('a phone leaves no gap under the sender line', () => {
  const message: ChatMessage = { kind: 'message', id: 'answer', role: 'assistant', text: 'Reply', sentChat: 'chat', conversationReply: reply, conversationProcess: { id: 'process' } };
  expect(conversationHeaderLayout(message, measureCtx(200, true), 'Long Agent')).toMatchObject({ height: 22, gapBelow: 0 });
});

it('puts an explicit owner reply reference in the bubble without reserving header height', () => {
  const message: ChatMessage = {
    kind: 'message', id: 'owner-reply', role: 'user', text: 'Reply',
    sentChat: 'chat', conversationReply: reply,
  };

  expect(conversationHeaderLayout(message, measureCtx(140), 'Owner')).toMatchObject({
    name: null, nameWidth: 0, wrap: false, processWidth: 0, height: 0, referenceInBubble: true,
  });
});
