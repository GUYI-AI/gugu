// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildSystemNoticeEnvelope, readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { ChatMessage } from '@session-chat/model';
import { isBranchNotice } from './BranchNotice';
import { isScheduledPrompt, scheduledPromptParts } from './ScheduledPrompt';

const at = '2026-12-24 10:22 UTC+8';
const notice = (messageId: string, content: string, ref?: 'branch') => buildSystemNoticeEnvelope({ messageId, content, at, ref });
const received = (text: string): ChatMessage => {
  const guguDelivery = readDeliveryEnvelope(text)!;
  return { kind: 'message', id: 'm', seq: 1, role: 'user', text: guguDelivery.body, guguDelivery } as unknown as ChatMessage;
};
const branch = notice('5f0c3e1a-7d42-4c8b-9a35-0b6f1c2d3e4f', 'The branch is now refund-alert', 'branch');
const renamed = notice('6f0c3e1a-7d42-4c8b-9a35-0b6f1c2d3e4f', 'Your owner renamed you.');

describe('branch notice', () => {
  it('is the line between two rules; every other Gugu notice keeps its card', () => {
    expect(scheduledPromptParts(received(branch)).map(isBranchNotice)).toEqual([true]);
    expect(scheduledPromptParts(received(renamed))).toEqual([]);
  });

  it('stands on its own line when it arrives in one batch with other messages', () => {
    const parts = scheduledPromptParts(received(`${branch}\n${renamed}`));
    expect(parts.map(isBranchNotice)).toEqual([true, false]);
    expect(parts.some(isScheduledPrompt)).toBe(false);
    expect(parts[0]!.guguDelivery!.body).toBe('The branch is now refund-alert');
  });
});
