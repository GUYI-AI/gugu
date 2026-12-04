import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionRecordResume } from '@gugu/session-core/session-record';
import { expect, it, vi } from 'vitest';
import { RecordDiskIndex } from '../../../../../../../packages/session-core/src/session-record/sources/record-disk-index';
import { TailReader } from '../../../../../../../packages/session-core/src/session-record/sources/tail-reader';
import { createDisplayMaintenance } from './display-maintenance';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';
import { openDisplayTimeline } from './display-timeline';
import { prepareDisplayRepair, type FoldRequest } from './fold';

vi.mock('@gugu/session-core/session-record/display-contract', async importOriginal => ({
  ...await importOriginal<typeof import('@gugu/session-core/session-record/display-contract')>(),
  DISPLAY_SEGMENT_BYTES: 8_192,
}));

const nativeId = 'f1b2c3d4-0000-4000-8000-000000000101';
const boundaryCount = 101;
const expectedIndexPrefix = process.env.GUGU_TEST_DECODER_PREFIX;

function nativeTurn(seq: number): string {
  const prompt = `prompt-${seq}`;
  const answer = `answer-${seq}`;
  const user = { type: 'user', uuid: prompt, parentUuid: seq ? `answer-${seq - 1}` : null, sessionId: nativeId,
    timestamp: new Date(seq * 1000).toISOString(), message: { role: 'user', content: `Question ${seq}` } };
  const assistant = { type: 'assistant', uuid: answer, parentUuid: prompt, sessionId: nativeId,
    timestamp: new Date(seq * 1000 + 1).toISOString(), message: { id: answer, role: 'assistant',
      content: [{ type: 'text', text: `Answer ${seq} ${'content '.repeat(640)}` }], stop_reason: 'end_turn' } };
  return JSON.stringify(user) + '\n' + JSON.stringify(assistant) + '\n';
}

function decoderGeneration(resume: SessionRecordResume | null): string | undefined {
  const outer = resume?.data as { root?: SessionRecordResume; generation?: string } | undefined;
  const root = outer?.root?.data as { generation?: string } | undefined;
  return root?.generation ?? outer?.generation;
}

it('restores each of 101 sealed display segments using its historical decoder generation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-decoder-boundaries-'));
  const record = join(root, `${nativeId}.jsonl`);
  const request: FoldRequest = { userData: root, sessionId: 'decoder-boundaries', worker: true,
    locator: { harness: 'claude', providerSessionId: nativeId, roots: [root], recordPath: record } };
  try {
    await writeFile(record, nativeTurn(0));
    const opened = await openDisplayTimeline(request);
    try {
      for (let seq = 1; seq < boundaryCount + 2; seq++) {
        await appendFile(record, nativeTurn(seq));
        await opened.timeline.catchUp();
        await opened.flush();
      }
    } finally { await opened.close(); }

    const directory = sessionDisplayDirectory(root, request.sessionId);
    const obsolete = join(directory, `decoder.${randomUUID()}.sqlite`);
    await writeFile(obsolete, 'no committed cursor references this generation');
    const report = vi.fn();
    createDisplayMaintenance(report)(request);
    await vi.waitFor(async () => {
      expect(report.mock.calls.map(([, error]) => String(error))).toEqual([]);
      await expect(readFile(obsolete)).rejects.toMatchObject({ code: 'ENOENT' });
    }, { timeout: 15_000 });

    const store = await openDisplayStore(root, request.sessionId, { existing: true });
    try {
      const head = (await store.head())!;
      expect(head.turnCount).toBe(boundaryCount + 2);
      const segments = (await store.segments({ limit: boundaryCount + 2 })).toReversed();
      const sealed = segments.filter(segment => segment.sealed);
      expect(sealed).toHaveLength(boundaryCount + 1);
      const historical = sealed.slice(0, boundaryCount);
      const generations = historical.map(segment => decoderGeneration(segment.to.resume));
      expect(generations).toEqual(Array.from({ length: boundaryCount }, () => expect.any(String)));
      expect(new Set(generations).size).toBe(boundaryCount);
      expect(generations).not.toContain(decoderGeneration(head.resume));
      if (expectedIndexPrefix) {
        const prefix = Buffer.alloc(Buffer.byteLength(expectedIndexPrefix));
        for (const generation of generations) {
          const file = await open(join(directory, `decoder.${generation}.sqlite`), 'r');
          try {
            expect((await file.read(prefix, 0, prefix.length, 0)).bytesRead).toBe(prefix.length);
            expect(prefix.toString()).toBe(expectedIndexPrefix);
          } finally { await file.close(); }
        }
      }

      const restored: string[] = [];
      const rewind = RecordDiskIndex.prototype.rewind;
      vi.spyOn(RecordDiskIndex.prototype, 'rewind').mockImplementation(function (this: RecordDiskIndex, revision) {
        restored.push(this.state<{ generation: string }>().generation);
        return rewind.call(this, revision);
      });
      const full = vi.spyOn(TailReader.prototype, 'readInitial');
      const bounded = vi.spyOn(TailReader.prototype, 'readPrefix');
      const expected = new Map(segments.map(segment => [segment.number, segment]));
      for (const original of historical) {
        await writeFile(join(directory, original.file), 'damaged');
        const repairedHead = await prepareDisplayRepair(request, { segment: original.number, generation: original.generation });
        expect(repairedHead).toEqual({ ...head, generation: repairedHead.generation });
        const [repaired] = await store.segments({ before: original.number + 1, limit: 1 });
        expect(repaired.generation).toBeGreaterThan(original.generation);
        expect(repaired).toEqual({ ...original, generation: repaired.generation, file: repaired.file });
        const actualSha = createHash('sha256').update(await readFile(join(directory, repaired.file))).digest('hex');
        expect(actualSha).toBe(original.sha256);
        expected.set(repaired.number, repaired);
      }
      expect(restored).toEqual(generations);
      expect(full).not.toHaveBeenCalled();
      expect(bounded).toHaveBeenCalledTimes(boundaryCount);
      expect(bounded.mock.calls.slice(1).every(([end, , options]) =>
        end < head.sourceBytes && options!.startByteOffset! > 0)).toBe(true);
      expect((await store.segments({ limit: boundaryCount + 2 })).toReversed()).toEqual([...expected.values()]);
    } finally { vi.restoreAllMocks(); await store.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
