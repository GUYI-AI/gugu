import { AcpTranscriptParser, decodeV2SessionUpdate } from '@gugu/session-core/acp';
import { describe, expect, it } from 'vitest';
import { transcriptionOutputs } from './transcription-output';

const call = {
  kind: 'mcp-tool-call', id: 'call-1', toolCallId: 'call-1', seq: 2,
  title: 'Transcribe audio', tool: 'transcribe_audio', server: 'media', status: 'running',
} as const;
const receipt = {
  type: 'artifact.ready', jobId: 'job-1', seq: 3, index: 0, kind: 'document',
  fileRef: { item_id: '00000000-0000-4000-8000-000000000106', version: 1 },
  filename: 'Interview.md', mimeType: 'text/markdown', sizeBytes: 384,
};

describe('transcriptionOutputs', () => {
  it('reads a structured artifact through the ACP tool update decoder', () => {
    const parser = new AcpTranscriptParser({ sessionId: 'transcription-replay' });
    const name = 'mcp__media__transcribe_audio';
    parser.pushEvent(decodeV2SessionUpdate({
      sessionUpdate: 'tool_call', toolCallId: 'fixture', title: name, kind: 'other', status: 'in_progress',
    }), 1000);
    const running = parser.activeTurn?.items[0];
    expect(running?.kind).toBe('mcp-tool-call');
    if (running?.kind !== 'mcp-tool-call') throw new Error('MCP call did not enter the transcript');
    const first = transcriptionOutputs(running, true, false);
    expect(first[0]?.status).toBe('running');

    parser.pushEvent(decodeV2SessionUpdate({
      sessionUpdate: 'tool_call_update', toolCallId: 'fixture', status: 'completed',
      rawOutput: { structuredContent: receipt },
    }), 2000);
    const completed = parser.activeTurn?.items[0];
    expect(completed?.kind).toBe('mcp-tool-call');
    if (completed?.kind !== 'mcp-tool-call') throw new Error('MCP result did not enter the transcript');
    expect(transcriptionOutputs(completed, true, false)[0]).toMatchObject({ id: first[0]?.id, status: 'ready' });
  });

  it('keeps one slot while transcribing and replaces it in place with the published file', () => {
    const pending = transcriptionOutputs(call, true, false);
    expect(pending).toEqual([{ id: 'call-1:transcription:0', kind: 'transcription', status: 'running' }]);
    expect(transcriptionOutputs({
      ...call, rawOutput: JSON.stringify({ type: 'job.updated', status: 'running', sourceDurationSeconds: 18.4 }),
    }, true, false)).toEqual(pending);
    const completed = { ...call, status: 'done', rawOutput: JSON.stringify({ structuredContent: receipt }) } as const;
    expect(transcriptionOutputs(completed, false, false)).toEqual([{
      id: pending[0]?.id, kind: 'transcription', status: 'ready',
      file: { filename: 'Interview.md', href: 'gugu-file://00000000-0000-4000-8000-000000000106', sizeBytes: 384 },
    }]);
  });

  it('keeps published files openable even before the provider settles the call', () => {
    expect(transcriptionOutputs({ ...call, rawOutput: JSON.stringify(receipt) }, true, false)[0]?.status)
      .toBe('ready');
  });

  it('opens the published transcript when the provider keeps only the text block', () => {
    const parser = new AcpTranscriptParser({ sessionId: 'transcription-text-block' });
    parser.pushEvent(decodeV2SessionUpdate({
      sessionUpdate: 'tool_call', toolCallId: 'fixture', title: 'mcp__gugu__transcribe_audio', kind: 'other', status: 'in_progress',
    }), 1000);
    parser.pushEvent(decodeV2SessionUpdate({
      sessionUpdate: 'tool_call_update', toolCallId: 'fixture', status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: JSON.stringify(receipt) } }],
    }), 2000);
    const completed = parser.activeTurn?.items[0];
    if (completed?.kind !== 'mcp-tool-call') throw new Error('MCP result did not enter the transcript');
    expect(completed.rawOutput).toBeUndefined();
    expect(transcriptionOutputs(completed, true, false)[0]).toMatchObject({ status: 'ready', file: { filename: 'Interview.md' } });
  });

  it('uses explicit failure and cancellation and reports a missing result', () => {
    expect(transcriptionOutputs({ ...call, status: 'error' }, true, false)[0]?.status).toBe('failed');
    expect(transcriptionOutputs(call, true, true)[0]?.status).toBe('cancelled');
    expect(transcriptionOutputs({ ...call, status: 'done' }, true, false)[0]?.status).toBe('unavailable');
    expect(transcriptionOutputs(call, false, false)[0]?.status).toBe('unavailable');
  });

  it.each([
    'unstructured text',
    JSON.stringify({ ...receipt, mimeType: 'text/html' }),
    JSON.stringify({ ...receipt, fileRef: { item_id: 'https://example.com/file.md' } }),
    JSON.stringify({ ...receipt, index: 1 }),
  ])('does not make an openable document from %s', rawOutput => {
    expect(transcriptionOutputs({ ...call, status: 'done', rawOutput }, false, false)[0]?.status).toBe('unavailable');
  });

  it('does not create a slot for other tools or calls owned by a subagent', () => {
    expect(transcriptionOutputs({ ...call, tool: 'read_file' }, true, false)).toEqual([]);
    expect(transcriptionOutputs({ ...call, parentToolCallId: 'worker' }, true, false)).toEqual([]);
  });
});
