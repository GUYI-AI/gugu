import { describe, expect, it } from 'vitest';
import type { McpToolCall } from '../acp/models/turns/tool-calls';
import type { TranscriptItem } from '../acp/models/turns/turn';
import { canBeReply, replyRoleOf } from './turn-reply';

// The one rule for what can be a turn's reply (C2 of the turn-identity contract). Each case here is a way a wrong item
// once took the reply slot, or a right one lost it: #4137 (interrupt and API-error lines), #4981 (hook notices).
const message = (role: 'user' | 'assistant', text: string, extra: Record<string, unknown> = {}) =>
  ({ kind: 'message', id: `t:message:${role}-${text.length}`, seq: 0, role, text, ...extra }) as TranscriptItem;
const send = (status: 'done' | 'error' | 'running', text = 'WH-ACK-2'): McpToolCall => ({ kind: 'mcp-tool-call', id: 't:tool:s1', toolCallId: 's1', seq: 1,
  title: 'Send', tool: 'message_send', server: 'plugin_gugu-product_gugu', status, rawInput: JSON.stringify({ chat_id: 'group', text }),
  ...(status === 'done' ? { outputText: JSON.stringify({ status: 'sent', message_id: '6417511d-8f36-4cbc-8cbb-81ce9f97df73' }) } : {}) } as McpToolCall);

describe('what can be a turn\'s reply', () => {
  it('never a person\'s message, a replayed fragment of one included', () => {
    expect(replyRoleOf(message('user', 'what can you do?'))).toBeNull();
    expect(replyRoleOf(message('user', 'what can you '))).toBeNull();
    expect(canBeReply(message('user', 'hey'))).toBe(false);
  });
  it('the agent\'s own words', () => {
    expect(replyRoleOf(message('assistant', 'I can help with software tasks.'))).toBe('spoken');
  });
  it('what the agent said through message_send, unless the send failed', () => {
    expect(replyRoleOf(send('done'))).toBe('send');
    expect(replyRoleOf(send('running'))).toBe('send');
    expect(replyRoleOf(send('error'))).toBeNull();
    expect(canBeReply(send('done'))).toBe(true);
  });
  it('[NO_REPLY] is the agent choosing not to answer, not an answer', () => {
    expect(replyRoleOf(message('assistant', '[NO_REPLY]'))).toBe('silence');
    expect(canBeReply(message('assistant', '[NO_REPLY]'))).toBe(false);
  });
  it('not a hook\'s notice on the assistant channel, an empty message, or a delivery shown on the agent\'s side', () => {
    expect(replyRoleOf(message('assistant', '**Notice:** Stop says: keep going'))).toBeNull();
    expect(replyRoleOf(message('assistant', '   '))).toBeNull();
    expect(replyRoleOf(message('assistant', 'forwarded', { guguDelivery: { route: 'chat' } }))).toBeNull();
  });
});
