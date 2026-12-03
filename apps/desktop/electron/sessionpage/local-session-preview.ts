import { basename } from 'node:path';
import { TranscriptAccessError } from '@gugu/core/local/agent/transcriptAccessError';
import { assertPathInScanRoots, newDigest, absorbFrame, readFrame, parseJsonLine } from '@gugu/core/local/agent/transcriptInventory';
import { requireTranscriptSourceSpec } from '@gugu/core/local/agent/transcriptSources/index';
import type { ImportedTranscriptTurn, TranscriptSource, TranscriptScanOptions } from '@gugu/core';
import { openWindowByteSource } from '@gugu/session-core/session-record/window-cache/file-source';
import { readBytePage, WINDOW_FRAME_BYTES } from '@gugu/session-core/session-record/window-cache/byte-page';
import { readJsonlWindow } from '@gugu/session-core/session-record/window-cache/jsonl-window';
import { createWindowBudget, WINDOW_LIMITS } from '@gugu/session-core/session-record/window-cache/read-budget';
import { transcriptPrefixMetadata } from './transcript-prefix-metadata';

export type LocalPreviewRequest = { filePath: string; engine: TranscriptSource; scanOptions: TranscriptScanOptions };
export type BoundedLocalPreview = Awaited<ReturnType<typeof readBoundedLocalSessionPreview>>;
const TURNS = 3, CHARS = 400, RECORDS = 64;
const clip = (turn: ImportedTranscriptTurn): ImportedTranscriptTurn => ({ ...turn,
  content: turn.content.length > CHARS ? `${turn.content.slice(0, CHARS)}…` : turn.content });

/** Runs on the preview thread. Two physical pages, never a prefix replay/count pass. */
export async function readBoundedLocalSessionPreview({ filePath, engine, scanOptions }: LocalPreviewRequest, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const spec = requireTranscriptSourceSpec(engine);
  await assertPathInScanRoots(filePath, spec, scanOptions);
  signal?.throwIfAborted();
  const source = await openWindowByteSource(filePath);
  const budget = createWindowBudget({ ...WINDOW_LIMITS, sourceBytes: WINDOW_FRAME_BYTES * 2, outputBytes: 32 * 1024 });
  try {
    const snapshot = await source.snapshot();
    const head = await readBytePage(source, { budget, signal, cursor: { ...snapshot, before: Math.min(snapshot.size, WINDOW_FRAME_BYTES) } });
    if (head.kind === 'reset') throw new Error('Native source changed during preview');
    const { bytes, end } = head;
    budget.charge('decodedBytes', bytes.length);
    const digest = newDigest();
    // Recover completed identity scalars from an oversized first metadata record.
    // The identity can be complete before the metadata record is. Do not infer it from body text.
    if (end < snapshot.size && !bytes.includes(10)) Object.assign(digest, transcriptPrefixMetadata(Buffer.from(bytes).toString('utf8'), engine));
    const turns: Array<{ start: number; turn: ImportedTranscriptTurn }> = [];
    const absorb = (line: string, start: number) => {
      const entry = parseJsonLine(line);
      if (!entry) return;
      const frame = readFrame(spec, entry);
      if (!frame || frame.sidechain) return;
      absorbFrame(digest, frame);
      if (frame.turn) turns.push({ start, turn: clip(frame.turn) });
    };
    const scanHead = () => {
      let start = 0, examined = 0;
      // Decode complete UTF-8 records. A split final row belongs to the next window.
      // A split character or partial JSON at the boundary must not create replacement text or a fake turn.
      for (let index = 0; index <= bytes.length; index++) {
        signal?.throwIfAborted();
        const eof = index === bytes.length;
        if (eof && end !== snapshot.size) return false;
        if (!eof && bytes[index] !== 10) continue;
        if (index > start) {
          if (examined++ === RECORDS) return false;
          budget.charge('examinedRecords', 1);
          absorb(Buffer.from(bytes.subarray(start, index)).toString('utf8'), start);
        }
        start = index + 1;
      }
      return true;
    };
    const complete = scanHead();
    const headTurns = turns.slice(0, TURNS);
    let tailTurns = turns.slice(Math.max(TURNS, turns.length - TURNS));
    let oversizedTail = false;
    if (!complete) {
      const tail = await readJsonlWindow(source, { budget, signal, limit: RECORDS });
      if (tail.kind === 'reset' || tail.snapshot.snapshotRevision !== snapshot.snapshotRevision) throw new Error('Native source changed during preview');
      oversizedTail = tail.headFragment !== null;
      const tailStart = turns.length;
      for (const record of [...tail.records].reverse()) {
        budget.charge('decodedBytes', record.bytes.length);
        absorb(Buffer.from(record.bytes).toString('utf8'), record.range.start);
      }
      // The physical windows can overlap: identity is the byte start, not text.
      const shown = new Set(headTurns.map(one => one.start));
      tailTurns = turns.slice(tailStart).filter(one => !shown.has(one.start)).slice(-TURNS);
    }
    signal?.throwIfAborted();
    if ((await source.snapshot()).snapshotRevision !== snapshot.snapshotRevision) throw new Error('Native source changed during preview');
    if (!digest.providerSessionId && !complete) throw new TranscriptAccessError('transcript-no-identity', filePath);
    if (complete && turns.length === 0) throw new TranscriptAccessError('transcript-empty', filePath);
    const result = { providerSessionId: digest.providerSessionId ?? basename(filePath, spec.fileExtension),
      title: digest.title ?? '（无标题会话）', cwd: digest.cwd,
      turnCount: complete ? turns.length : null,
      incomplete: !complete, oversizedTail,
      head: headTurns.map(one => one.turn), tail: tailTurns.map(one => one.turn) };
    // Account for the envelope of this bounded response.
    const accounted = { ...result, io: { ...budget.counters } };
    for (let iteration = 0; iteration < 3; iteration++) accounted.io.outputBytes = Buffer.byteLength(JSON.stringify(accounted));
    budget.charge('outputBytes', accounted.io.outputBytes);
    return { ...result, io: budget.counters };
  } finally { await source.close(); }
}
