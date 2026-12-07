import { describe, expect, it } from 'vitest';
import { sentAttachmentOf } from '../../session-record/sent-attachment';
import { AcpTranscriptParser } from '../reducer/parser';
import type { NormalizedEvent } from '../reducer/normalized-event';
import { guguToolEvent, type GuguToolSpelling } from './gugu-tool-identity';

const call = (title: string, rawInput: unknown, extra: Partial<Extract<NormalizedEvent, { kind: 'tool_call' }>> = {}): NormalizedEvent => ({
  kind: 'tool_call', toolCallId: 'X', title, toolKind: 'other', status: 'completed', parentToolCallId: null, locations: [],
  rawInput: JSON.stringify(rawInput), ...extra,
});

function fold(spelling: GuguToolSpelling, ...events: NormalizedEvent[]) {
  const parser = new AcpTranscriptParser({ sessionId: 's' });
  for (const event of events) parser.pushEvent(guguToolEvent(event, spelling));
  return parser.activeTurn?.items ?? [];
}

const PROXIED: GuguToolSpelling = { kind: 'proxied', prefix: 'tool::gugu::', proxyTool: 'tool_call', toolArg: 'tool_id', argsArg: 'arguments', evidence: 'fixture' };
const HERMES: GuguToolSpelling = { kind: 'proxied', prefix: 'mcp__gugu__', proxyTool: 'tool_call', callsArg: 'calls', toolArg: 'name', argsArg: 'arguments', evidence: 'fixture' };

describe('guguToolEvent', () => {
  it('reads every tool of a host runtime (the phone) as Gugu\'s, by its bare name', () => {
    expect(fold({ kind: 'host' }, call('message_send', { chat_id: 'c', text: 'hi' }))).toMatchObject([
      { kind: 'mcp-tool-call', server: 'gugu', tool: 'message_send', rawInput: '{"chat_id":"c","text":"hi"}' },
    ]);
  });

  it('names Claude\'s plugin-installed Gugu tools by their canonical name', () => {
    const claude: GuguToolSpelling = { kind: 'listed', prefix: 'mcp__plugin_gugu-product_gugu__', evidence: 'fixture' };
    expect(fold(claude, call('x', {}, { toolName: 'mcp__plugin_gugu-product_gugu__message_send' }))).toMatchObject([
      { kind: 'mcp-tool-call', server: 'gugu', tool: 'message_send' },
    ]);
    expect(fold(claude, call('x', {}, { toolName: 'mcp__github__search' }))).toMatchObject([{ kind: 'mcp-tool-call', server: 'github', tool: 'search' }]);
  });

  it('opens a proxied call to the Gugu tool it names, with that tool\'s own arguments', () => {
    expect(fold(PROXIED, call('tool_call', { tool_id: 'tool::gugu::message_send', arguments: { chat_id: 'c' } }))).toMatchObject([
      { kind: 'mcp-tool-call', server: 'gugu', tool: 'message_send', rawInput: '{"chat_id":"c"}' },
    ]);
  });

  it('opens a batch of one; a batch of several stays the proxy\'s own row (hermes)', () => {
    const one = { calls: [{ name: 'mcp__gugu__message_send', arguments: { chat_id: 'c' } }] };
    expect(fold(HERMES, call('tool_call', one))).toMatchObject([{ kind: 'mcp-tool-call', server: 'gugu', tool: 'message_send', rawInput: '{"chat_id":"c"}' }]);
    const two = { calls: [one.calls[0], { name: 'mcp__gugu__message_history', arguments: {} }] };
    expect(fold(HERMES, call('tool_call', two))).not.toMatchObject([{ kind: 'mcp-tool-call' }]);
  });

  it('leaves a proxied call to another server, and a canonical name, as they came', () => {
    expect(fold(PROXIED, call('tool_call', { tool_id: 'tool::github::search', arguments: {} }))).not.toMatchObject([{ kind: 'mcp-tool-call' }]);
    expect(fold(PROXIED, call('mcp__github__search', {}))).toMatchObject([{ kind: 'mcp-tool-call', server: 'github', tool: 'search' }]);
  });

  it('a phone agent\'s file send is a sent file in its task view', () => {
    const items = fold({ kind: 'host' }, call('message_send', { chat_id: 'c', file_path: '/data/phone-note.txt' }, {
      rawOutput: JSON.stringify({ ok: true, message_id: 'msg:1b0f2c4e-0000-4000-8000-000000000001', chat_id: 'c', file_name: 'phone-note.txt', file: 'gugu-file://f' }),
    }));
    expect(items.map((item) => sentAttachmentOf(item))).toMatchObject([{ messageId: '1b0f2c4e-0000-4000-8000-000000000001', name: 'phone-note.txt' }]);
  });
});
