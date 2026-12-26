import { describe, expect, it } from 'vitest';
import { toolFromItem } from '@session-chat/components/rows/tools/tool/tool.def';
import type { SegmentCtx } from '@session-chat/core/units';
import { defaultChatTranslator } from '@session-chat/localization';
import type { ToolNode } from '@session-chat/model';
import { makeContractCtx } from './contract';

const fixture = { id: 'call', seq: 1, toolCallId: 'call', title: 'Call', status: 'done' } as const;
const translate = defaultChatTranslator;

function project(item: ToolNode, pending = new Set<string>()) {
  const ctx: SegmentCtx = {
    caches: makeContractCtx({}).caches,
    active: true,
    expanded: () => false,
    plan: () => null,
    translate,
    pendingToolCallIds: () => pending,
    terminalSnapshot: () => null,
  };
  return toolFromItem(item, ctx);
}

describe('tool row projection', () => {
  it('keeps a zero match count and marks only the pending call as awaiting permission', () => {
    const call: ToolNode = { ...fixture, kind: 'search-tool-call', query: 'subject', matchCount: 0, status: 'running' };
    expect(project(call, new Set(['call']))).toMatchObject({
      kind: 'tool', name: translate('transcript.search'), status: 'running',
      inputSummary: 'subject (0 matches)', awaitingPermission: true,
    });
    expect(project(call, new Set(['other'])).awaitingPermission).toBe(false);
  });

  it("names a phone agent's file read by the file it opened", () => {
    const call = { ...fixture, kind: 'mcp-tool-call', server: 'gugu', tool: 'phone_file_read', rawInput: '{"file_path":"sales.csv"}' } as ToolNode;
    expect(project(call)).toMatchObject({ name: translate('transcript.read'), inputSummary: 'sales.csv' });
    // A chat file's link is not shown: the row asks the host for the file's name.
    const link = 'gugu-file://0b6f0c1e-7a52-4c1b-9d0e-2f3a4b5c6d7e';
    const linked = project({ ...call, rawInput: JSON.stringify({ file_path: link, offset: 8192 }) } as ToolNode);
    expect(linked.file).toBe(link);
    expect(linked.inputSummary).toBeUndefined();
  });

  it("names Gugu's own guide by what it is and its topic, and another server's tool of that name as an MCP tool", () => {
    const call = (server: string): ToolNode => ({ ...fixture, kind: 'mcp-tool-call', server, tool: 'guide_read', rawInput: '{"topic":"pages"}' });
    expect(project(call('gugu'))).toMatchObject({ name: translate('transcript.guide'), inputSummary: 'pages' });
    expect(project(call('other'))).toMatchObject({ name: translate('transcript.mcp'), inputSummary: 'other, guide_read' });
    expect(project({ ...call('gugu'), tool: 'phone_table', rawInput: '{"file_path":"sales.csv"}' } as ToolNode)).toMatchObject({ name: translate('transcript.read'), inputSummary: 'sales.csv' });
  });

  it('keeps provider summary and output ahead of raw fallbacks while retaining the raw request', () => {
    const call: ToolNode = {
      ...fixture, kind: 'unknown-tool-call', name: '', toolKind: 'other', inputSummary: 'provider summary',
      rawInput: '{"url":"https://example.invalid"}', rawOutput: 'raw response', outputText: 'provider output', trimmedChars: 32,
    };
    expect(project(call)).toMatchObject({
      name: translate('transcript.tool'), inputSummary: 'provider summary',
      request: call.rawInput, result: 'provider output',
      transportNote: translate('transcript.outputTrimmed', { chars: 32 }),
    });
    expect(project({ ...call, inputSummary: undefined, outputText: undefined })).toMatchObject({
      inputSummary: 'https://example.invalid', result: 'raw response',
    });
  });

  it('puts unsuccessful outcomes in completion labels and keeps the notification rows done', () => {
    expect(project({
      ...fixture, kind: 'subagent-done-tool-call', outcome: 'failed', name: '', agentId: 'internal-id', launchToolCallId: 'launch',
    })).toMatchObject({
      name: translate('transcript.subagentFailed'), status: 'done', inputSummary: undefined,
    });
    expect(project({
      ...fixture, kind: 'background-command-done-tool-call', outcome: 'stopped', name: 'build', launchToolCallId: 'launch',
    })).toMatchObject({
      name: translate('transcript.commandStopped'), status: 'done', inputSummary: 'build',
    });
  });
});

it('does not split emoji at the 200-unit summary limit or truncate the request itself', () => {
  const head = 'x'.repeat(199), text = head + '🌿end';
  const request = (rawInput: string) => project({ ...fixture, kind: 'unknown-tool-call', name: 'check', toolKind: 'other', rawInput });
  for (const raw of [text, JSON.stringify(text), JSON.stringify({ query: text })]) {
    expect.soft(request(raw)).toMatchObject({ inputSummary: head, request: raw });
  }
  expect(request(JSON.stringify({ q: text.slice(3), page: 1 })).inputSummary).toBe('q: ' + head.slice(3));
  expect(request(text.slice(1)).inputSummary).toBe(head.slice(1) + '🌿');
  expect(request(head + 'a b').inputSummary).toBe(head + 'a');
});
