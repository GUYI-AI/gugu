// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_CONFIG, buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { conversationHeaderLayout } from './conversation-header-layout';

vi.mock('../readable-label', async (importOriginal) => ({
  ...await importOriginal<typeof import('../readable-label')>(),
  readableLabel: (text: string, _ctx: MeasureCtx, _width: number, size: number, lineHeight: number) => ({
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

it.each([200, 100, 60])('gives the process the full width without reserving a sender or quote at %i px', width => {
  const message: ChatMessage = {
    kind: 'message', id: 'answer', role: 'assistant', text: 'Reply',
    sentChat: 'chat', conversationReply: reply, conversationProcess: { id: 'process' },
  };

  expect(conversationHeaderLayout(message, measureCtx(width), 'Long Agent')).toMatchObject({
    name: null, nameWidth: 0, wrap: false, gap: 8,
    processCtx: { width }, processWidth: 20, height: 28,
  });
});

it('a phone leaves no gap under the process line', () => {
  const message: ChatMessage = { kind: 'message', id: 'answer', role: 'assistant', text: 'Reply', sentChat: 'chat', conversationReply: reply, conversationProcess: { id: 'process' } };
  expect(conversationHeaderLayout(message, measureCtx(200, true), 'Long Agent')).toMatchObject({ height: 22, gapBelow: 0 });
});

it('reserves no header for an explicit owner reply (its quote opens the bubble)', () => {
  const message: ChatMessage = {
    kind: 'message', id: 'owner-reply', role: 'user', text: 'Reply',
    sentChat: 'chat', conversationReply: reply,
  };

  expect(conversationHeaderLayout(message, measureCtx(140), 'Owner')).toMatchObject({
    name: null, nameWidth: 0, wrap: false, processWidth: 0, height: 0,
  });
});
