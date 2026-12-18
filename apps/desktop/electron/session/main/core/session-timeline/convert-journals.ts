import { rm } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { log } from '@main/lib/logger';
import { deleteV1, journalConversion, journalsToConvert, keepV1, switchToBase } from '../sessions/session-journal';
import { convertJournalInFold } from './record-timeline';
import { locateRow, readSessionRow } from './session-rows';

export type JournalConversionResult = 'converted' | 'differs' | 'skipped';

/**
 * A session's v1 journal converted (`journal-convert.ts`, in the fold process), then, in this order and each only after
 * the one before: checked, the v2 file switched to go on from the conversion, and the v1 file deleted. A conversion
 * that folds differently keeps the v1 file and is said in the log.
 */
export async function convertSessionJournal(sessionId: string): Promise<JournalConversionResult> {
  const row = readSessionRow(sessionId, { includeArchived: true });
  if (!row) return 'skipped';
  const conversion = await journalConversion(sessionId);
  if (!conversion) return 'skipped';
  try {
    const verdict = await convertJournalInFold(row, locateRow(row, true), conversion);
    if (!verdict) return 'skipped';
    if (!verdict.same) {
      await keepV1(sessionId, conversion, verdict.where);
      log.warn('sessionJournal: the converted journal folds differently; its v1 file is kept', { sessionId, where: verdict.where });
      return 'differs';
    }
    if (!(await switchToBase(sessionId, conversion))) return 'skipped';
    await deleteV1(sessionId);
    return 'converted';
  } finally {
    await rm(conversion.work, { recursive: true, force: true });
  }
}

const converting = new Map<string, Promise<JournalConversionResult | 'failed'>>();

/**
 * @@@convert-before-fold - The session's v1 journal converted (`convertSessionJournal`) before its timeline folds it
 * (`timeline-entries.ts` `acquire`), or by the background pass: whichever asks first runs it, the other waits for it.
 * A timeline never opens on a v1 journal its conversion then switches away from under it. A failed conversion is
 * said in the log and keeps the v1 file, which is read as it is.
 */
export function convertJournalOnce(sessionId: string): Promise<JournalConversionResult | 'failed'> {
  const running = converting.get(sessionId);
  if (running) return running;
  const conversion = convertSessionJournal(sessionId).catch((error: unknown) => {
    log.error('sessionJournal: conversion failed; its v1 file is kept', { sessionId, error: String(error) });
    return 'failed' as const;
  }).finally(() => converting.delete(sessionId));
  converting.set(sessionId, conversion);
  return conversion;
}

/** Every session's v1 journal converted, one at a time, until `signal` aborts (`session-index/background.ts`). */
export async function convertJournalsInBackground(signal: AbortSignal): Promise<void> {
  const started = Date.now();
  const counts: Record<JournalConversionResult | 'failed', number> = { converted: 0, differs: 0, skipped: 0, failed: 0 };
  for (const sessionId of await journalsToConvert()) {
    if (signal.aborted) return;
    counts[await convertJournalOnce(sessionId)] += 1;
    await setImmediate();
  }
  if (counts.converted + counts.differs + counts.failed > 0) log.info('sessionJournal: journals converted', { ...counts, elapsedMs: Date.now() - started });
}
