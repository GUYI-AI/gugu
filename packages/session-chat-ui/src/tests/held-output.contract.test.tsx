import { describe, expect, it } from 'vitest';
import { SEGMENTERS } from '@session-chat/components/engine/unit-registry';
import type { SegmentCtx } from '@session-chat/core/units';
import { defaultChatTranslator } from '@session-chat/localization';
import type { ToolNode } from '@session-chat/model';
import { DEFAULT_THEME } from '@session-chat/core/theme';
import { layoutToolPayload, type ToolPayloadItem } from '@session-chat/components/rows/tools/tool/tool.layout';
import { createHeldOutputs, holdsOutput, type HeldOutputState } from '@session-chat/state/held-outputs';
import { makeContractCtx } from './contract';

const translate = defaultChatTranslator;
const outputRecord = { start: 120, bytes: 9000, outputText: { chars: 4000, head: 'first', tail: 'last' } };
const command: ToolNode = {
  kind: 'execute-tool-call', id: 'run', seq: 1, toolCallId: 'run', title: 'Bash', status: 'done', command: 'cat log', outputRecord,
};
const generic: ToolNode = {
  kind: 'unknown-tool-call', id: 'fetch', seq: 2, toolCallId: 'fetch', title: 'Fetch', status: 'done', name: 'fetch',
  toolKind: 'other', rawInput: '{"url":"https://example.invalid"}', outputRecord,
};

function data(item: ToolNode, held?: HeldOutputState) {
  const ctx: SegmentCtx = {
    caches: makeContractCtx({}).caches,
    active: false,
    expanded: () => false,
    plan: () => null,
    translate,
    pendingToolCallIds: () => new Set(),
    terminalSnapshot: () => null,
    heldOutput: id => (id === item.id ? held : undefined),
  };
  const [unit] = SEGMENTERS[item.kind].segment(item, ctx);
  return unit.data as Record<string, unknown>;
}

describe('a tool output left in the session record', () => {
  it('says it is being read until its card has read it, then draws it as the result', () => {
    expect(data(generic)).toMatchObject({ heldNote: translate('transcript.outputHeldReading'), request: generic.rawInput });
    expect(data(generic)).not.toHaveProperty('result');
    expect(data(generic, { kind: 'reading' })).toMatchObject({ heldNote: translate('transcript.outputHeldReading') });
    const read = data(generic, { kind: 'read', outputText: 'page text' });
    expect(read).toMatchObject({ result: 'page text', request: generic.rawInput });
    expect(read).not.toHaveProperty('heldNote');
    expect(data(command, { kind: 'read', outputText: 'the whole log' })).toMatchObject({ outputText: 'the whole log' });
  });

  it('says the output is gone from the record, or that the read failed, where the result would be', () => {
    expect(data(generic, { kind: 'gone' })).toMatchObject({ heldNote: translate('transcript.outputRecordGone'), request: generic.rawInput });
    expect(data(generic, { kind: 'failed' })).toMatchObject({ heldNote: translate('transcript.outputHeldFailed') });
    expect(translate('transcript.outputRecordGone')).not.toMatch(/original record/i);
    // A command card draws no result slot to say it in.
    expect(data(command, { kind: 'gone' })).not.toHaveProperty('heldNote');
  });

  it('lays the note out under the request, marked as the result', () => {
    const item: ToolPayloadItem = { id: 'fetch', status: 'done', request: '{"url":"x"}', heldNote: translate('transcript.outputRecordGone') };
    const sections = layoutToolPayload(item, 640, DEFAULT_THEME.fonts, true);
    expect(sections.map(section => section.slot)).toEqual(['request', 'held']);
    expect(sections[1].lines[0].text).toBe(`← ${translate('transcript.outputRecordGone')}`);
    expect(layoutToolPayload(item, 640, DEFAULT_THEME.fonts, false)).toEqual([]);
  });

  it('leaves a tool without a held output as it was', () => {
    const inline = { ...generic, outputRecord: undefined, outputText: 'inline' } as ToolNode;
    expect(data(inline, { kind: 'gone' })).toMatchObject({ result: 'inline' });
    expect(data(inline)).not.toHaveProperty('heldNote');
  });

  it('reads each held output once; a failed read is read again', async () => {
    const held = createHeldOutputs();
    const reads: string[] = [];
    let fail = true;
    const read = async (id: string) => {
      reads.push(id);
      if (id === 'gone') return 'record-gone' as const;
      if (fail) throw new Error('offline');
      return { outputText: `text of ${id}` };
    };
    await held.load('run', read);
    expect(held.get('run')).toEqual({ kind: 'failed' });
    fail = false;
    await held.load('run', read);
    await held.load('run', read);
    expect(held.get('run')).toEqual({ kind: 'read', outputText: 'text of run' });
    await held.load('gone', read);
    expect(held.get('gone')).toEqual({ kind: 'gone' });
    expect(reads).toEqual(['run', 'run', 'gone']);
  });

  it('finds a held call nested in a tool group', () => {
    const turns = [{ items: [{ id: 'group', kind: 'tool-group', children: [command] }] }];
    expect(holdsOutput(turns, 'run')).toBe(true);
    expect(holdsOutput(turns, 'group')).toBe(false);
    expect(holdsOutput(turns, 'missing')).toBe(false);
  });
});
