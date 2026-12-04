import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { appendFile, readFile, readdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { TOOL_OUTPUT_INLINE_BYTES } from '@gugu/session-core/session-record';
import { attachSessionDisplay, displayToolOutput } from './display-reader';
import { openDisplayTimeline } from './display-timeline';
import { prepareSessionDisplay, type FoldRequest } from './fold';
import { encodeDisplayTurn } from './display-segment-disk';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';
import type { DisplayTurn } from '@gugu/session-core/session-record/display-contract';

const id = 'f1b2c3d4-0000-4000-8000-000000000002';
// Multi-byte text: the line's byte length, not its character count, is what the record is read by.
const large = `开头 ${'输出的一行 output line\n'.repeat(400)} 结尾`;
const small = 'a short result';

type Shape = { following: number; second?: boolean; lateResult?: boolean };

function claudeRecord({ following, second, lateResult }: Shape) {
  const lines: string[] = [];
  let parentUuid: string | null = null;
  const add = (type: string, uuid: string, message: object) => {
    lines.push(JSON.stringify({ type, uuid, parentUuid, sessionId: id, timestamp: new Date(lines.length * 1000).toISOString(), message }));
    parentUuid = uuid;
  };
  add('user', 'u0', { role: 'user', content: 'run two commands' });
  add('assistant', 'a0', { id: 'm0', role: 'assistant', stop_reason: 'tool_use', content: [
    { type: 'tool_use', id: 'large', name: 'Bash', input: { command: 'cat big.txt' } },
    { type: 'tool_use', id: 'small', name: 'Bash', input: { command: 'echo hi' } },
  ] });
  if (!lateResult) add('user', 'r-large', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'large', content: large }] });
  add('user', 'r-small', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'small', content: small }] });
  add('assistant', 'end0', { id: 'me0', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] });
  if (second) {
    add('user', 'u-second', { role: 'user', content: 'once more' });
    add('assistant', 'a-second', { id: 'm-second', role: 'assistant', stop_reason: 'tool_use', content: [
      { type: 'tool_use', id: 'large2', name: 'Bash', input: { command: 'cat big.txt' } },
    ] });
    add('user', 'r-large2', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'large2', content: large }] });
    add('assistant', 'end-second', { id: 'me-second', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] });
  }
  for (let seq = 1; seq <= following; ++seq) {
    add('user', `u${seq}`, { role: 'user', content: `prompt ${seq}` });
    add('assistant', `a${seq}`, { id: `m${seq}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'answer' }] });
  }
  return lines.join('\n') + '\n';
}

/** The output's late line, as the record appends it after everything else. */
const lateLargeResult = JSON.stringify({ type: 'user', uuid: 'r-large', parentUuid: null, sessionId: id, timestamp: new Date(999_000).toISOString(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'large', content: large }] } }) + '\n';

async function staged(shape: number | Shape) {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-tool-output-'));
  const record = join(root, `${id}.jsonl`);
  await writeFile(record, claudeRecord(typeof shape === 'number' ? { following: shape } : shape));
  const request: FoldRequest = { userData: root, sessionId: 'session', locator: { harness: 'claude', providerSessionId: id, roots: [root] } };
  await prepareSessionDisplay(request);
  return { root, record, request };
}

async function opened(request: FoldRequest) {
  const display = await openDisplayTimeline(request);
  const detach = attachSessionDisplay(display.timeline, display.store);
  return { ...display, close: async () => { await detach(); await display.close(); } };
}

async function storedTools(display: Awaited<ReturnType<typeof opened>>) {
  const { turns: [row] } = await display.store.readPage({ beforeSeq: 1, limit: 1 });
  const tool = (callId: string) => row!.turn.items.find(item => 'toolCallId' in item && item.toolCallId === callId)!;
  return { row: row!, large: tool('large'), small: tool('small') };
}

it.each([0, 24])('keeps a large settled output in the record and reads it back (%i rounds after it)', async following => {
  const { root, request } = await staged(following);
  try {
    expect(Buffer.byteLength(large)).toBeGreaterThan(TOOL_OUTPUT_INLINE_BYTES);
    for (const time of ['first open', 'reopen']) {
      const display = await opened(request);
      try {
        const { row, large: held, small: inline } = await storedTools(display);
        expect(display.timeline.getSnapshot().turns.some(turn => turn.id === row.turn.id), time).toBe(following === 0);
        expect(held).not.toHaveProperty('outputText');
        expect(held).toHaveProperty('outputRecord.outputText.chars', large.length);
        expect(inline).toHaveProperty('outputText', small);
        expect(inline).not.toHaveProperty('outputRecord');
        await expect(displayToolOutput(display.timeline, held.id)).resolves.toEqual({ outputText: large });
        await expect(displayToolOutput(display.timeline, inline.id)).resolves.toEqual({ outputText: small });
      } finally {
        await display.close();
      }
    }
    const directory = sessionDisplayDirectory(root, request.sessionId);
    const segments = (await readdir(directory)).filter(file => file.endsWith('.jsonl'));
    const stored = (await Promise.all(segments.map(file => readFile(join(directory, file), 'utf8')))).join('');
    expect(stored).toContain(small);
    expect(stored).not.toContain(large.slice(200, 600));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const rewritten = large.replace('输出的一行', '另一行内容');

it('folds a record replaced by another file again, so a held output is read from the file now there', async () => {
  const { root, record, request } = await staged(24);
  try {
    await (await opened(request)).close();
    await writeFile(record + '.new', (await readFile(record, 'utf8')).replace('输出的一行', '另一行内容'));
    await rename(record + '.new', record);
    const display = await opened(request);
    try {
      const { large: held } = await storedTools(display);
      await expect(displayToolOutput(display.timeline, held.id)).resolves.toEqual({ outputText: rewritten });
    } finally {
      await display.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('says record-gone when the record was rewritten in place under its display files, and the rest still reads', async () => {
  const { root, record, request } = await staged(24);
  try {
    const before = await opened(request);
    const { row } = await storedTools(before).finally(() => before.close());
    // Same file and size: the display directory is still taken as folded from it.
    await writeFile(record, (await readFile(record, 'utf8')).replace('输出的一行', '另一行内容'));
    const display = await opened(request);
    try {
      const { large: held, small: inline, row: again } = await storedTools(display);
      expect(again.turn.items.map(item => item.id)).toEqual(row.turn.items.map(item => item.id));
      await expect(displayToolOutput(display.timeline, held.id)).resolves.toBe('record-gone');
      await expect(displayToolOutput(display.timeline, inline.id)).resolves.toEqual({ outputText: small });
    } finally {
      await display.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** Writes the rows of the session's one segment back as `rewrite` gives them, with the index updated to match. */
async function rewriteSegment(root: string, sessionId: string, rewrite: (row: DisplayTurn) => DisplayTurn) {
  const store = await openDisplayStore(root, sessionId);
  const directory = sessionDisplayDirectory(root, sessionId);
  try {
    const [segment] = await store.segments();
    const lines = (await store.readSegment(segment.number)).map(row => ({ text: encodeDisplayTurn(rewrite(row)), id: row.turn.id }));
    const body = lines.map(line => line.text).join('');
    await writeFile(join(directory, segment.file), body);
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const db = new Database(join(directory, 'directory.sqlite'));
    try {
      db.transaction(() => {
        let offset = 0;
        const update = db.prepare('UPDATE turn_versions SET offset = ?, bytes = ?, sha256 = ? WHERE generation = ? AND segment = ? AND turnId = ?');
        for (const { text, id: turnId } of lines) {
          update.run(offset, Buffer.byteLength(text), sha(text), segment.generation, segment.number, turnId);
          offset += Buffer.byteLength(text);
        }
        db.prepare('UPDATE segments SET json = ? WHERE generation = ? AND number = ?').run(
          JSON.stringify({ ...segment, bytes: offset, sha256: sha(body) }), segment.generation, segment.number);
      })();
    } finally { db.close(); }
  } finally { await store.close(); }
}

async function toolsOfFirstTurns(display: Awaited<ReturnType<typeof opened>>) {
  const { turns } = await display.store.readPage({ beforeSeq: 2, limit: 2 });
  const items = turns.flatMap(row => row.turn.items);
  return (callId: string) => items.find(item => 'toolCallId' in item && item.toolCallId === callId)!;
}

it('reads a row written with its large output inline next to a row that left it in the record, in one segment', async () => {
  const { root, request } = await staged({ following: 24, second: true });
  try {
    // The first turn as a display file from before outputs were left in the record has it: output inline.
    await rewriteSegment(root, request.sessionId, row => row.turn.seq !== 0 ? row : { ...row, turn: { ...row.turn,
      items: row.turn.items.map(item => {
        if (!('outputRecord' in item) || !item.outputRecord) return item;
        const { outputRecord: _held, ...inline } = item;
        return { ...inline, outputText: large } as typeof item;
      }) } });
    const display = await opened(request);
    try {
      const tool = await toolsOfFirstTurns(display);
      expect(tool('large')).toHaveProperty('outputText', large);
      expect(tool('large')).not.toHaveProperty('outputRecord');
      expect(tool('large2')).toHaveProperty('outputRecord.outputText.chars', large.length);
      await expect(displayToolOutput(display.timeline, tool('large').id)).resolves.toEqual({ outputText: large });
      await expect(displayToolOutput(display.timeline, tool('large2').id)).resolves.toEqual({ outputText: large });
    } finally {
      await display.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([0, 24])('reads back a large output that came in a later batch than its call (%i rounds after the call)', async following => {
  const { root, record, request } = await staged({ following, lateResult: true });
  try {
    await (await opened(request)).close();
    await appendFile(record, lateLargeResult);
    const display = await opened(request);
    try {
      const { large: held } = await storedTools(display);
      expect(held).not.toHaveProperty('outputText');
      expect(held).toHaveProperty('outputRecord.outputText.chars', large.length);
      await expect(displayToolOutput(display.timeline, held.id)).resolves.toEqual({ outputText: large });
    } finally {
      await display.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
