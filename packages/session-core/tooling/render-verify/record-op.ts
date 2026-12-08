/** Render-verify: one step of a decoded record (no node imports; shared by the node and browser layers). */
import type { RecordEntry, SessionRecordSourceEvents } from '../../src/session-record/contract';

export type Harness = 'claude' | 'codex';
type ResetReason = Parameters<SessionRecordSourceEvents['onReset']>[0];
/** One step of a decoded record: entries, or a reset (a rewind or rollback makes the reader read the record again). */
export type RecordOp = RecordEntry | { reset: ResetReason };
export const isReset = (op: RecordOp): op is { reset: ResetReason } => 'reset' in op;
