import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { readRecordImage } from '@gugu/session-core/session-record';
import { attachSessionDisplay, displayToolImage } from './display-reader';
import { openDisplayTimeline } from './display-timeline';
import { prepareDisplayRepair, prepareSessionDisplay, type FoldRequest } from './fold';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';
import { writeLegacyDisplayFixture } from './display-legacy-test-fixture';

const id = 'f1b2c3d4-0000-4000-8000-000000000001';
const firstBytes = Buffer.alloc(54_000, 0xa5);
for (const offset of [24, 51_000, 53_991]) firstBytes.fill(0xff, offset, offset + 3);
const firstImage = firstBytes.toString('base64');
const secondImage = Buffer.alloc(120, 0xff).toString('base64');
const images = [firstImage, secondImage];
const imageDigest = (data: string) => createHash('sha256').update(data).digest('hex');

function claudeRecord(following: number, lateResult = false, answer = 'answer') {
  const lines: string[] = [];
  let parentUuid: string | null = null;
  const add = (type: string, uuid: string, message: object) => {
    lines.push(JSON.stringify({ type, uuid, parentUuid, sessionId: id,
      timestamp: new Date(lines.length * 1000).toISOString(), message }));
    parentUuid = uuid;
  };
  add('user', 'u0', { role: 'user', content: '查看工具截图' });
  add('assistant', 'a0', { id: 'm0', role: 'assistant', stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: 'capture', name: 'mcp__browser__screenshot', input: {} }] });
  const addResult = () => add('user', 'result0', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'capture', content: [
    { type: 'text', text: '同一行的两张图' },
    ...images.map(data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })),
  ] }] });
  if (!lateResult) addResult();
  add('assistant', 'end0', { id: 'me0', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '截图完成' }] });
  for (let seq = 1; seq <= following; ++seq) {
    add('user', `u${seq}`, { role: 'user', content: `prompt ${seq}` });
    add('assistant', `a${seq}`, { id: `m${seq}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] });
  }
  if (lateResult) addResult();
  return lines.join('\n') + '\n';
}

type ImageCase = {
  path: string;
  following: number;
  splitRead?: boolean;
  escapedSmallImage?: boolean;
  largeEscape?: number;
  unicodeEscape?: boolean;
  splitEscape?: boolean;
};
it.each<ImageCase>([
  { path: 'visible round', following: 0, splitRead: false, escapedSmallImage: false },
  { path: 'older round across two reads', following: 24, splitRead: true, escapedSmallImage: false },
  { path: 'older round with an escaped small image', following: 24, splitRead: false, escapedSmallImage: true },
  { path: 'large image with a slash escape after the threshold', following: 0, largeEscape: 68_000 },
  { path: 'large image with a slash escape in the tail probe', following: 0, largeEscape: 71_988 },
  { path: 'large image with a Unicode escape in the head probe', following: 24, largeEscape: 32, unicodeEscape: true },
  { path: 'large image with a slash escape split across reads', following: 24, largeEscape: 68_000, splitEscape: true },
])('reads both tool images after display preparation and reopen ($path)', async ({ following, splitRead, escapedSmallImage, largeEscape, unicodeEscape, splitEscape }) => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-tool-image-'));
  try {
    const escapedLarge = largeEscape === undefined ? firstImage
      : firstImage.slice(0, largeEscape) + (unicodeEscape ? '\\u002f' : '\\/') + firstImage.slice(largeEscape + 1);
    const body = claudeRecord(following).replace(firstImage, escapedLarge);
    const extension = splitEscape && largeEscape !== undefined ? padBeforeEscape(body, escapedLarge, largeEscape) : '';
    const prefix = splitRead ? ignoredRecord('x'.repeat(244 * 1024)) : extension;
    const native = prefix + (escapedSmallImage ? body.replace(secondImage, secondImage.replaceAll('/', '\\/')) : body);
    await writeFile(join(root, `${id}.jsonl`), native);
    const request: FoldRequest = { userData: root, sessionId: 'session', locator: { harness: 'claude', providerSessionId: id, roots: [root] } };
    const head = await prepareSessionDisplay(request);
    expect.soft(head.sourceBytes).toBe(Buffer.byteLength(native));
    expect.soft(head.resume?.data).toMatchObject({ root: { data: { tail: { lineOffset: Buffer.byteLength(native) } } } });
    const opened = await openDisplayTimeline(request, { readRecordImage });
    try {
      const closeReader = attachSessionDisplay(opened.timeline, opened.store);
      try {
        await checkImages(opened, native, following, escapedLarge, Boolean(escapedSmallImage));
      } finally {
        await closeReader();
      }
    } finally {
      await opened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('reads a historical tool result that arrives after the round has left the visible window', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-late-image-'));
  const file = join(root, `${id}.jsonl`);
  const request: FoldRequest = { userData: root, sessionId: 'session', locator: { harness: 'claude', providerSessionId: id, roots: [root] } };
  const native = claudeRecord(40, true);
  const lastLine = native.lastIndexOf('\n', native.length - 2) + 1;
  try {
    await writeFile(file, native.slice(0, lastLine));
    const opened = await openDisplayTimeline(request, { readRecordImage });
    const detach = attachSessionDisplay(opened.timeline, opened.store);
    try {
      const { turns: [before] } = await opened.store.readPage({ beforeSeq: 1, limit: 1 });
      expect(before?.turn.seq).toBe(0);
      expect(before?.images).toEqual([]);
      expect(opened.timeline.getSnapshot().turns.some(turn => turn.id === before?.turn.id)).toBe(false);
      await appendFile(file, native.slice(lastLine));
      await opened.timeline.catchUp();
      const head = await opened.flush();
      expect(head.sourceBytes).toBe(Buffer.byteLength(native));
      expect(head.resume?.data).toMatchObject({ root: { data: { tail: { lineOffset: Buffer.byteLength(native) } } } });
      await checkImages(opened, native, 40, firstImage, false);
    } finally {
      await detach();
      await opened.close();
    }
    const reopened = await openDisplayTimeline(request, { readRecordImage });
    const detachReopened = attachSessionDisplay(reopened.timeline, reopened.store);
    try {
      await checkImages(reopened, native, 40, firstImage, false);
    } finally {
      await detachReopened();
      await reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('refreshes the remaining index keys after a late event upgrades its sealed segment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-late-upgrade-'));
  const file = join(root, `${id}.jsonl`);
  const request: FoldRequest = { userData: root, sessionId: 'session', locator: { harness: 'claude', providerSessionId: id, roots: [root] } };
  const native = claudeRecord(80, true, 'x'.repeat(480_000));
  const lateAt = native.lastIndexOf('\n', native.length - 2) + 1;
  const next = JSON.stringify({ type: 'user', uuid: 'after-late', parentUuid: 'result0', sessionId: id,
    timestamp: new Date(163_000).toISOString(), message: { role: 'user', content: 'a new turn after the late result' } }) + '\n';
  try {
    await writeFile(file, native.slice(0, lateAt));
    await prepareSessionDisplay(request);
    const store = await openDisplayStore(root, request.sessionId);
    try {
      const segment = (await store.segments()).find(one => one.sealed && one.firstSeq === 0)!;
      await writeLegacyDisplayFixture(store, sessionDisplayDirectory(root, request.sessionId), segment);
    } finally { await store.close(); }

    let repairs = 0;
    const opened = await openDisplayTimeline(request, { repair: async position => {
      expect(position.upgrade).toBe(true);
      const head = await prepareDisplayRepair(request, position);
      repairs++;
      return head;
    } });
    try {
      const index = opened.store.index;
      const getMany = index.getMany.bind(index);
      const lookups: { repairs: number; keys: readonly string[] }[] = [];
      const spy = vi.spyOn(index, 'getMany').mockImplementation((namespace, keys) => {
        if (namespace === 'seenEntries') lookups.push({ repairs, keys });
        return getMany(namespace, keys);
      });
      try {
        await appendFile(file, native.slice(lateAt) + next);
        await opened.timeline.catchUp();
        const head = await opened.flush();
        expect(repairs).toBe(1);
        const stop = lookups.findIndex(one => one.repairs > 0);
        expect(stop).toBeGreaterThan(0);
        expect(lookups[stop - 1].keys).toEqual(expect.arrayContaining(['claude:result0', 'claude:after-late']));
        expect(lookups[stop].keys).toEqual(['claude:after-late']);
        expect(head.sourceBytes).toBe(Buffer.byteLength(native + next));
        const { turns: [first] } = await opened.store.readPage({ beforeSeq: 1, limit: 1 });
        expect(first.images[0].refs).toHaveLength(2);
        expect(opened.timeline.getSnapshot().turns.at(-1)?.items[0]).toMatchObject({ text: 'a new turn after the late result' });
      } finally { spy.mockRestore(); }
    } finally { await opened.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);

function ignoredRecord(padding: string) {
  return JSON.stringify({ type: 'file-history-snapshot', padding }) + '\n';
}

function padBeforeEscape(body: string, image: string, offset: number) {
  const beforeSlash = Buffer.byteLength(body.slice(0, body.indexOf(image) + offset));
  return ignoredRecord('x'.repeat(256 * 1024 - 1 - Buffer.byteLength(ignoredRecord('')) - beforeSlash));
}

async function checkImages(opened: Awaited<ReturnType<typeof openDisplayTimeline>>, native: string, following: number, escapedLarge: string, escapedSmallImage: boolean) {
  const { turns: [row] } = await opened.store.readPage({ beforeSeq: 1, limit: 1 });
  const tool = row?.turn.items.find(item => 'toolCallId' in item && item.toolCallId === 'capture');
  expect(tool).toBeDefined();
  const itemId = tool!.id;
  expect(opened.timeline.getSnapshot().turns.some(turn => turn.id === row?.turn.id)).toBe(following === 0);
  const refs = row?.images.find(image => image.itemId === itemId)?.refs;
  const position = (data: string) => Buffer.byteLength(native.slice(0, native.indexOf(data)));
  if (escapedSmallImage) {
    expect.soft(refs?.map(ref => ref?.start)).toEqual([position(firstImage), undefined]);
    expect.soft(tool).toHaveProperty('images.1', { mimeType: 'image/png', data: secondImage });
    expect.soft(JSON.stringify(row).includes(firstImage)).toBe(false);
  } else {
    expect.soft(refs?.map(ref => ref?.start)).toEqual([escapedLarge, secondImage].map(position));
    expect.soft(tool).toHaveProperty('imageRefs', images.map(data => ({ mimeType: 'image/png', chars: data.length })));
    expect.soft(tool).not.toHaveProperty('images');
    expect.soft(JSON.stringify(row).includes(escapedLarge)).toBe(false);
    expect.soft(JSON.stringify(row).includes('!gugu-elided:')).toBe(false);
  }
  for (const [index, expected] of images.entries()) {
    const read = await displayToolImage(opened.timeline, itemId, index);
    expect.soft(read && { mimeType: read.mimeType, chars: read.data.length, sha256: imageDigest(read.data) })
      .toEqual({ mimeType: 'image/png', chars: expected.length, sha256: imageDigest(expected) });
  }
}
