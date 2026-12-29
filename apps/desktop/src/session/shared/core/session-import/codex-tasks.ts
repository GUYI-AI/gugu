import { defineEvent } from '@shared/lib/ipc/events';

export const codexClaimsChanged = defineEvent<void>('session-import:codex-claims-changed');

/** Local ChatGPT/Codex tasks. Bodies and source database handles stay in a child process. */
export function sameRolloutSegment(left: string, right: string) {
  return left.replace(/\.jsonl\.zst$/, '.jsonl') === right.replace(/\.jsonl\.zst$/, '.jsonl');
}

export type CodexTaskHistoryFile = {
  /** Physical identity from this scan, excluded from the published source revision. */
  stamp?: string;
  relativePath: string;
  nativeId: string;
  cwd: string;
  sizeBytes: number;
  historyBase: { thread_id: string; end_ordinal_exclusive: number; end_byte_offset: number } | null;
};
export type CodexTaskSourceRow = {
  named?: boolean;
  id: string;
  title: string;
  cwd: string;
  relativePath: string;
  updatedAt: number;
  sizeBytes: number;
  revision: string;
  manualOnly?: boolean;
  /** Current rollout plus every immutable ancestor needed for native resume. */
  files: CodexTaskHistoryFile[];
};
export type CodexTaskScan = {
  status: 'ready' | 'unavailable';
  reason?: 'missing-index' | 'unsupported-index';
  /** Claims being checked separately from the available originals. */
  pending: number;
  indexed: number;
  missing: number;
  invalid: number;
  blocked: { id: string; title: string; reason: 'missing-original' | 'missing-history' | 'invalid-history' }[];
  rows: CodexTaskSourceRow[];
};
export type ImportCodexTaskParams = { id: string; revision: string; automatic?: true };
export type CodexTaskImportResult = {
  items: ({ id: string } & ({ status: 'imported' | 'existing'; projectId: string; sessionId: string }
    | { status: 'changed' | 'missing' | 'failed'; message?: string }))[];
};
