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

/** Every session's v1 journal converted, one at a time, until `signal` aborts (`session-index/background.ts`). */
export async function convertJournalsInBackground(signal: AbortSignal): Promise<void> {
  const started = Date.now();
  const counts: Record<JournalConversionResult | 'failed', number> = { converted: 0, differs: 0, skipped: 0, failed: 0 };
  for (const sessionId of await journalsToConvert()) {
    if (signal.aborted) return;
    try {
      counts[await convertSessionJournal(sessionId)] += 1;
    } catch (error) {
      if (signal.aborted) return;
      counts.failed += 1;
      log.error('sessionJournal: conversion failed; its v1 file is kept', { sessionId, error: String(error) });
    }
    await setImmediate();
  }
  if (counts.converted + counts.differs + counts.failed > 0) log.info('sessionJournal: journals converted', { ...counts, elapsedMs: Date.now() - started });
}
