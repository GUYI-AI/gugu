import { describe, expect, it } from 'vitest';
import { AcpTranscriptParser, decodeSessionUpdate, guguToolEvent, type NormalizedEvent } from '@gugu/session-core/acp';
import { mcpToolNamesOn, type AcpClient } from '@gugu/session-core/agents/plugins';
import { sentAttachmentsOf } from '@gugu/session-core/session-record/sent-attachment';
import { withServerTitledMcpIdentity } from './mcp-call';
import { provider } from './index';

describe('a Kiro 3.8.2 MCP call', () => {
  it('is drawn once, as the call it reports titled `@gugu/<tool>`; its proxy steps stay its own', () => {
    // As kiro-cli 3.8.2 streams one send (mac1, 2026-12-06).
    const meta = (extra: object) => ({ kiro: { toolOrigin: 'default', ...extra } });
    const updates = [
      { toolCallId: 't0', title: 'Tool Load', rawInput: { id: 'tool::gugu::message_send' }, _meta: meta({}) },
      { toolCallId: 't1', title: 'Tool Call', rawInput: { tool_id: 'tool::gugu::message_send', arguments: { chat_id: 'c', text: 'hi' } }, _meta: meta({}) },
      { toolCallId: 't2', title: '@gugu/message_send', rawInput: { chat_id: 'c', text: 'hi' }, _meta: meta({ serverName: 'gugu' }) },
    ];
    const seen: NormalizedEvent[] = [];
    const client = withServerTitledMcpIdentity(() => ({ sessionEvent: ({ event }) => { seen.push(event); } }) as AcpClient)(null as never);
    for (const update of updates) client.sessionEvent({ sessionId: 's', event: decodeSessionUpdate({ sessionUpdate: 'tool_call', kind: 'other', status: 'completed', ...update }) });
    const parser = new AcpTranscriptParser({ sessionId: 's' });
    for (const event of seen) parser.pushEvent(guguToolEvent(event, mcpToolNamesOn(provider.capabilities.mcp, 'acp')));
    expect(parser.activeTurn?.items.filter((item) => item.kind === 'mcp-tool-call')).toMatchObject([{ server: 'gugu', tool: 'message_send' }]);
  });

  it('reads the sent file of a call whose result Kiro wraps as `{response, message, imageBase64Urls}`', () => {
    const receipt = JSON.stringify({ status: 'sent', message_id: 'msg:d6c8aad2-acaf-456f-aeba-dcd04c25cf5a', file_name: 'notes.txt', size_bytes: 8, mime_type: 'text/plain', source_link: 'gugu-chat://c/d6c8aad2-acaf-456f-aeba-dcd04c25cf5a' });
    const seen: NormalizedEvent[] = [];
    const client = withServerTitledMcpIdentity(() => ({ sessionEvent: ({ event }) => { seen.push(event); } }) as AcpClient)(null as never);
    // As kiro-cli 3.8.2 reports a file send (mac1, 2026-12-07): the call, then its result in an update.
    client.sessionEvent({ sessionId: 's', event: decodeSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 't2', title: '@gugu/message_send', kind: 'other', status: 'in_progress',
      rawInput: { chat_id: 'c', text: 'notes', file_path: '/work/notes.txt' }, _meta: { kiro: { serverName: 'gugu' } } }) });
    client.sessionEvent({ sessionId: 's', event: decodeSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed', rawOutput: { response: receipt, imageBase64Urls: [], message: receipt } }) });
    const parser = new AcpTranscriptParser({ sessionId: 's' });
    for (const event of seen) parser.pushEvent(guguToolEvent(event, mcpToolNamesOn(provider.capabilities.mcp, 'acp')));
    expect(parser.activeTurn?.items.flatMap((item) => sentAttachmentsOf(item))).toMatchObject([{ messageId: 'd6c8aad2-acaf-456f-aeba-dcd04c25cf5a', name: 'notes.txt' }]);
  });
});
