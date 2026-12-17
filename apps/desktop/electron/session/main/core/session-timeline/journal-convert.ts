import { closeSync, fsyncSync, openSync, writeSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { encodeJournalTurn, readJournalPrefix, TIMELINE_SEGMENT_TURNS, type JournalV2Line, type TurnFold } from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { openFold, type FoldRequest, type Receipts } from './fold';

/**
 * @@@journal-convert - A session's v1 journal (one whole turn per line) as v2 lines (`journal-v2.ts`), which the v2
 * file then goes on from in its place (its `base` line, `session-journal.ts` `switchToBase`). What a v1 line becomes is
 * the fold's to say, as for a turn written now: the session is folded as it is (`convertJournal`), and each journal turn
 * it read from the v1 file keeps whole only the references the agent's record does not hold (`journalResolved`); a turn
 * the agent keeps no record of stays whole. The result is checked by folding the session both ways
 * (`verifyConversion`); only a conversion that folds to the same turns replaces the v1 file, and only then is it deleted.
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

type Options = { receipts?: Receipts; warn?: (message: string) => void };

/**
 * Writes `conversion.base`: each turn line of the v1 file's first `size` bytes as a v2 line, in order. A conversion
 * stopped halfway leaves `<base>.part`, which the next one removes and writes again: only the rename makes the base.
 */
export async function convertJournal(request: FoldRequest, conversion: Conversion, options: Options = {}): Promise<void> {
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
    // The stored segments written (and with them every stored turn told), and a checkpoint `verifyConversion` goes on from.
    await opened.write();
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
        turn: encodeJournalTurn(line.turn, line.recorded && refs !== undefined, new Set(refs ?? [])),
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
 * The session folded as it is and folded with `conversion.base` in place of its v1 file give the same turns, in order,
 * pictures compared by what they are, not where they are kept. Where they first differ, by turn id, when they do not.
 */
export async function verifyConversion(request: FoldRequest, conversion: Conversion, options: Options = {}): Promise<ConversionVerdict> {
  const asIs = await openFold(folded(request, conversion, 'as-is'), { live: false, ...options });
  try {
    const converted = await openFold(folded(request, conversion, 'converted'), { live: false, ...options });
    try {
      await Promise.all([asIs.write(), converted.write()]);
      // Turn by turn, stored then the tail: where each fold drew its line between the two is its own.
      const pictures = [new Map<string, string>(), new Map<string, string>()] as const;
      const [a, b] = [turnsOf(asIs.fold, pictures[0]), turnsOf(converted.fold, pictures[1])];
      for (let index = 0; ; index += 1) {
        const [one, other] = await Promise.all([a.next(), b.next()]);
        if (one.done && other.done) break;
        if (one.done || other.done || said(one.value) !== said(other.value)) {
          return { same: false, where: `turn ${index} (${(one.done ? null : one.value.id) ?? (other.done ? null : other.value.id)})` };
        }
      }
      for (const [item, places] of pictures[0]) if (pictures[1].get(item) !== places) return { same: false, where: `pictures of ${item}` };
      return pictures[0].size === pictures[1].size ? { same: true } : { same: false, where: 'pictures' };
    } finally {
      converted.fold.dispose();
    }
  } finally {
    asIs.fold.dispose();
  }
}

/** The session's fold in the conversion's directory: as it is, or with the converted history (`journalBase`). */
function folded(request: FoldRequest, conversion: Conversion, which: 'as-is' | 'converted'): FoldRequest {
  return {
    ...request,
    checkpoint: join(conversion.work, `${which}.checkpoint`),
    turns: join(conversion.work, `${which}.turns`),
    ...(which === 'converted' ? { journalBase: conversion.base } : {}),
  };
}

/** A fold's turns, stored then its tail, one segment held at a time; the stored pictures' places put in `pictures`. */
async function* turnsOf(fold: TurnFold, pictures: Map<string, string>): AsyncGenerator<TranscriptTurn> {
  for (let index = 0; index * TIMELINE_SEGMENT_TURNS < fold.storedCount; index += 1) {
    const segment = await fold.segment(index);
    for (const [item, places] of segment.images) pictures.set(item, said(places));
    yield* segment.turns;
  }
  yield* fold.tail();
}

/** A value as compared: a picture's place (`RecordImageRef`) said by its contents' size and ends, not by file and offset. */
function said(value: unknown): string {
  return JSON.stringify(value ?? null, (key, inner: unknown) => {
    if (inner && typeof inner === 'object' && 'path' in inner && 'start' in inner && 'chars' in inner && 'head' in inner && 'tail' in inner) {
      const { chars, head, tail } = inner as { chars: number; head: string; tail: string };
      return { chars, head, tail };
    }
    return inner;
  });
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
