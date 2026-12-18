import type { SessionRecordLocator } from '@gugu/session-core/session-record';
import { codexRolloutPath, codexRolloutRoot } from '@gugu/core/local/codex-rollout-path';

/** 保序去重并丢掉空串 —— 两个候选指向同一个目录时（`CLAUDE_CONFIG_DIR=~/.claude`）只留一份。 */
export function candidates(paths: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const path of paths) {
    const value = path?.trim();
    if (!value || out.includes(value)) continue;
    out.push(value);
  }
  return out;
}

/**
 * Where a harness keeps its records: a locator without the session's own (`placed` names it). Apart from `locate.ts`,
 * which reads the plugin registry: the fold process and the index worker place records, and must not load it.
 */
export type RecordPlace = Omit<SessionRecordLocator, 'providerSessionId' | 'recordPath'>;

/** The record of `providerSessionId` in `place`: the file the harness reported (`recordPath`) when it reads one. */
export function placed(place: RecordPlace, providerSessionId: string, path: string | undefined): SessionRecordLocator {
  if (place.harness === 'codex' && path !== undefined) {
    const recordPath = codexRolloutPath(providerSessionId, path);
    // The tail stays in the reported store. Referenced parent/child records may live in an existing native store.
    return { ...place, providerSessionId, recordPath, roots: candidates([codexRolloutRoot(recordPath), ...place.roots]) };
  }
  // The file the harness reported itself (Claude Code's `transcript_path`, `session-record-location.ts`), read as is.
  return { ...place, providerSessionId, ...(place.harness === 'claude' && path ? { recordPath: path } : {}) };
}
