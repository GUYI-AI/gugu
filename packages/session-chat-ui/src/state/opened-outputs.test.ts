// A file the agent opened gets a card under its turn, unless that same turn already sent it in a message
// (shuxue, 2026-12-07, option B): then the message holds it and the card would only repeat it.
import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '@session-chat/model';
import { collectOpenedOutputs } from './opened-outputs';

const PICTURE = '/Users/me/gugu-home/file-store/bac4eb/image-bac4ebf54d60.jpeg';
let seq = 0;
const call = (tool: string, input: Record<string, unknown>, output: unknown, extra: Record<string, unknown> = {}) => {
  const id = `c${++seq}`;
  return {
    kind: 'mcp-tool-call', id, seq: 0, toolCallId: id, title: `mcp__gugu__${tool}`, server: 'gugu', tool, status: 'done',
    rawInput: JSON.stringify(input), outputText: typeof output === 'string' ? output : JSON.stringify(output), parentToolCallId: null,
    ...extra,
  };
};
const open = (target: { path?: string; url?: string }) => call('session_open_in_tab', target, { opened: true, ...target, intent: 'pinned' });
const send = (input: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  call('message_send', { chat_id: 'chat-1', text: 'here it is', ...input }, { status: 'sent', message_id: 'msg:5f0c', file_name: 'image.jpeg' }, extra);
const put = (filePath: string, itemId: string) =>
  call('file_put', { chat_id: 'chat-1', file_path: filePath }, { status: 'put', file: `gugu-file://${itemId}`, name: 'image.jpeg' });
const turn = (items: unknown[]): TranscriptTurn => ({
  id: 't1', seq: 1, initiator: 'user', startedAt: 1_000, endedAt: 61_000, items: items as TranscriptTurn['items'], outcome: { kind: 'done' },
});
const cards = (items: unknown[]) => collectOpenedOutputs([turn(items)])[0]!.map((entry) => entry.output);

describe('opened-file cards and the files a turn sent', () => {
  it('a picture opened and sent by the same path in one turn gets no card', () => {
    expect(cards([open({ path: PICTURE }), send({ file_path: PICTURE })])).toEqual([]);
  });

  it('a file only opened keeps its card', () => {
    expect(cards([open({ path: PICTURE }), send({})])).toEqual([{ kind: 'file', path: PICTURE }]);
  });

  it('a folder file sent by the link file_put answered for that path is the same file', () => {
    expect(cards([put(PICTURE, '0f2d3c4b-1a2b-4c3d-8e9f-0a1b2c3d4e5f'), open({ path: PICTURE }),
      send({ file: 'gugu-file://0f2d3c4b-1a2b-4c3d-8e9f-0a1b2c3d4e5f' })])).toEqual([]);
  });

  it('Codex: the answer is read from the kept MCP result, not the "Wall time … Output:" text beside it', () => {
    const codex = (item: ReturnType<typeof call>) => {
      const answer = item.outputText;
      return { ...item, rawOutput: JSON.stringify({ content: [{ type: 'text', text: answer }] }), outputText: `Wall time: 0.4991 seconds\nOutput:\n${answer}` };
    };
    const id = '0f2d3c4b-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
    // Opened by a relative path: only the answer says where it is.
    const opened = codex(call('session_open_in_tab', { path: 'image.jpeg' }, { opened: true, path: PICTURE, intent: 'pinned' }));
    expect(cards([opened])).toEqual([{ kind: 'file', path: PICTURE }]);
    expect(cards([codex(put(PICTURE, id)), opened, codex(send({ file: `gugu-file://${id}` }))])).toEqual([]);
  });

  it('sending another file, or a send that failed, leaves the card', () => {
    expect(cards([open({ path: PICTURE }), send({ file_path: '/Users/me/other.jpeg' })])).toEqual([{ kind: 'file', path: PICTURE }]);
    expect(cards([open({ path: PICTURE }), send({ file_path: PICTURE }, { status: 'error' })])).toEqual([{ kind: 'file', path: PICTURE }]);
  });

  it('a relative file_path is not matched: its session directory is not known here', () => {
    expect(cards([open({ path: PICTURE }), send({ file_path: 'image-bac4ebf54d60.jpeg' })])).toEqual([{ kind: 'file', path: PICTURE }]);
  });

  it('a file:// page of the sent file is the same file', () => {
    expect(cards([open({ url: `file://${PICTURE}` }), send({ file_path: PICTURE })])).toEqual([]);
  });

  it('a send in another turn does not hide this turn\'s card', () => {
    const [first, second] = collectOpenedOutputs([turn([open({ path: PICTURE })]), { ...turn([send({ file_path: PICTURE })]), id: 't2' }]);
    expect(first!.map((entry) => entry.output)).toEqual([{ kind: 'file', path: PICTURE }]);
    expect(second).toEqual([]);
  });
});
