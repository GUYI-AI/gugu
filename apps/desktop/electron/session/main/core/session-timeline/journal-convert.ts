import { closeSync, fsyncSync, openSync, writeSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { readAllLines } from '@gugu/core/local/jsonl.mjs';
import { basename, join } from 'node:path';
import { encodeJournalTurn, IMAGE_PROBE_CHARS, readJournalPrefix, TIMELINE_SEGMENT_TURNS, type JournalV2Line, type ReadBounds, type RecordImageRef, type TurnFold } from '@gugu/session-core/session-record';
import type { ToolImage, ToolImageRef, TranscriptItem, TranscriptTurn } from '@gugu/session-core/acp';
import { openFold, type FoldRequest, type Receipts } from './fold';

/**
 * @@@journal-convert - A session's v1 journal (one whole turn per line) as v2 lines (`journal-v2.ts`), which the v2
 * file then goes on from in its place (its `base` line, `session-journal.ts` `switchToBase`). What a v1 line becomes is
 * the fold's to say, as for a turn written now: the session is folded as it is (`convertJournal`), and each journal turn
 * it read from the v1 file keeps whole the references the agent's record does not hold (`journalResolved`) and its
 * compactions (`compactionsOf`); a turn the agent keeps no record of stays whole. The result is checked by folding the
 * session both ways (`verifyConversion`); only a conversion that folds to the same turns replaces the v1 file, and only
 * then is it deleted.
 * Both folds read the session's files only as far as the first read them (`ReadBounds`): what is written meanwhile is
 * the v2 file's to carry on with (`switchToBase` keeps every line), not a difference. One fold is open at a time: the
 * first leaves its turns in a file (`as-is.timeline`), which the second is compared with turn by turn.
 */
export type Conversion = {
  /** The v1 file, and how much of it the v2 file goes on from (its head's `prefix`). */
  v1: string;
  size: number;
  /** The converted history (`<session>.v2base.jsonl`); written as `<base>.part` and renamed when whole. */
  base: string;
  /** The conversion's own directory, for the folds' checkpoints and stores: made anew, removed by the host after. */
  work: string;
};

export type ConversionVerdict = { same: true } | { same: false; where: string };

/** `readBounds`: the same for the conversion and its check, so that both fold the same files as far. */
type Options = { receipts?: Receipts; warn?: (message: string) => void; readBounds: ReadBounds };

/**
 * Writes `conversion.base`: each turn line of the v1 file's first `size` bytes as a v2 line, in order. A conversion
 * stopped halfway leaves `<base>.part`, which the next one removes and writes again: only the rename makes the base.
 */
export async function convertJournal(request: FoldRequest, conversion: Conversion, options: Options): Promise<void> {
  await rm(conversion.work, { recursive: true, force: true });
  await rm(`${conversion.base}.part`, { force: true });
  await mkdir(conversion.work, { recursive: true });
  // What the record does not hold of each journal turn read from the v1 file, by where its line starts there.
  const missing = new Map<number, readonly string[]>();
  const v1 = basename(conversion.v1);
  const opened = await openFold(folded(request, conversion, 'as-is'), {
    live: false,
    ...options,
    journalResolved: (line, refs) => { if (basename(line.path) === v1) missing.set(line.start, refs); },
  });
  try {
    await opened.fold.resolveTail();
    // The stored segments written, and with them every stored turn told.
    await opened.write();
    // The session as it folds now, for `verifyConversion` to compare with.
    const output = openSync(timelineFile(conversion), 'w');
    try {
      for await (const line of timelineOf(opened.fold)) writeSync(output, `${line}\n`);
    } finally {
      closeSync(output);
    }
  } finally {
    opened.fold.dispose();
  }
  const part = `${conversion.base}.part`;
  // Written as each line of the v1 file is read (`readJournalPrefix` hands lines over synchronously): one held at a time.
  const output = openSync(part, 'w');
  try {
    await readJournalPrefix(conversion.v1, conversion.size, (texts, starts) => texts.forEach((text, index) => {
      const line = v1Line(text);
      if (!line) return;
      const refs = missing.get(starts[index]!);
      const v2: JournalV2Line = {
        k: 'turn', key: line.id, at: line.at, ...(line.recorded ? { recorded: true as const } : {}),
        turn: encodeJournalTurn(line.turn, line.recorded && refs !== undefined, new Set([...refs ?? [], ...compactionsOf(line.turn.items)])),
      };
      writeSync(output, `${JSON.stringify(v2)}\n`);
    }));
    fsyncSync(output);
  } finally {
    closeSync(output);
  }
  await rename(part, conversion.base);
}

/**
 * The session folded with `conversion.base` in place of its v1 file gives the turns it folded to as it was
 * (`convertJournal`'s `as-is.timeline`), in order, reading its files as far (`readBounds`); pictures compared by what they
 * are, not where or whether they are kept apart (`said`). Where they first differ, by turn id, when they do not.
 */
export async function verifyConversion(request: FoldRequest, conversion: Conversion, options: Options): Promise<ConversionVerdict> {
  // Folded from the start, never on from an earlier check's checkpoint.
  const fold = folded(request, conversion, 'converted');
  await rm(fold.checkpoint, { force: true });
  await rm(fold.turns, { recursive: true, force: true });
  const converted = await openFold(fold, { live: false, ...options });
  try {
    await converted.write();
    const asIs = readAllLines(timelineFile(conversion))[Symbol.asyncIterator]();
    const now = timelineOf(converted.fold);
    for (let index = 0; ; index += 1) {
      const [one, other] = await Promise.all([asIs.next(), now.next()]);
      if (one.done && other.done) return { same: true };
      if (one.done || other.done || one.value !== other.value) {
        const said = (other.done ? one.value : other.value) as string;
        return { same: false, where: `turn ${index} (${(JSON.parse(said) as TranscriptTurn).id})` };
      }
    }
  } finally {
    converted.fold.dispose();
  }
}

/** The session's turns as it folded at conversion (`timelineOf`), one line each. */
const timelineFile = (conversion: Conversion) => join(conversion.work, 'as-is.timeline');

/** The session's fold in the conversion's directory: as it is, or with the converted history (`journalBase`). */
function folded(request: FoldRequest, conversion: Conversion, which: 'as-is' | 'converted'): FoldRequest {
  return {
    ...request,
    checkpoint: join(conversion.work, `${which}.checkpoint`),
    turns: join(conversion.work, `${which}.turns`),
    ...(which === 'converted' ? { journalBase: conversion.base } : {}),
  };
}

/** A fold's turns as compared (`said`), stored then its tail, one segment held at a time. */
async function* timelineOf(fold: TurnFold): AsyncGenerator<string> {
  for (let index = 0; index * TIMELINE_SEGMENT_TURNS < fold.storedCount; index += 1) {
    const segment = await fold.segment(index);
    const places = new Map(segment.images);
    for (const turn of segment.turns) yield said(turn, places);
  }
  for (const turn of fold.tail()) yield said(turn, new Map());
}

/**
 * A turn as compared. A tool's pictures are said by what they are, their size and ends, whether they are in the item
 * (`images`) or kept apart (`imageRefs`, with their places in the segment): a picture the record holds in a place the
 * source cannot point to stays in the item, where v1 kept it apart in its own line.
 */
function said(turn: TranscriptTurn, places: ReadonlyMap<string, readonly RecordImageRef[]>): string {
  return JSON.stringify(turn, (_key, inner: unknown) => {
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return inner;
    const { images, imageRefs, ...rest } = inner as { id?: string; images?: ToolImage[]; imageRefs?: ToolImageRef[] };
    if (!images?.length && !imageRefs?.length) return inner;
    const kept = rest.id === undefined ? undefined : places.get(rest.id);
    const pictures = images?.length
      ? images.map(({ mimeType, data }) => ({ mimeType, chars: data.length, head: data.slice(0, IMAGE_PROBE_CHARS), tail: data.slice(-IMAGE_PROBE_CHARS) }))
      : imageRefs!.map(({ mimeType, chars }, index) => {
        const place = kept?.[index];
        return place ? { mimeType, chars: place.chars, head: place.head, tail: place.tail } : { mimeType, chars };
      });
    return { ...rest, pictures };
  });
}

/**
 * A v1 turn's compactions, by reference: kept whole. v1 drew a compaction as its line holds it (the runtime's summary and
 * time), where a reference draws the record's; the conversion changes nothing that is drawn.
 */
function compactionsOf(items: readonly TranscriptItem[]): string[] {
  return items.flatMap((item) => item.kind === 'tool-group' ? compactionsOf(item.children as TranscriptItem[])
    : item.kind === 'compaction' && item.compactionId ? [`compaction:${item.compactionId}`] : []);
}

type V1Line = { id: string; at: number; turn: TranscriptTurn; recorded: boolean };

function v1Line(text: string): V1Line | null {
  let line: unknown;
  try { line = JSON.parse(text); } catch { return null; }
  if (!line || typeof line !== 'object') return null;
  const { id, at, turn, recorded } = line as Record<string, unknown>;
  if (typeof id !== 'string' || typeof at !== 'number' || !turn || typeof turn !== 'object' || !Array.isArray((turn as TranscriptTurn).items)) return null;
  return { id, at, turn: turn as TranscriptTurn, recorded: recorded === true };
}
