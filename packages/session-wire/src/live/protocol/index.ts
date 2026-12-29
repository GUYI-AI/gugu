import type { SerializedError, Unsubscribe } from '@gugu/session-shared';
import { z } from 'zod';
import type { Patch } from '../state/immer-setup';

export type { Patch };

export const liveCursorSchema = z.object({
  generation: z.number().int().nonnegative(),
  sequence: z.number().int().nonnegative(),
});

export type LiveCursor = z.infer<typeof liveCursorSchema>;

export const liveCursorEntrySchema = z.object({
  model: z.string(),
  key: z.unknown(),
  cursor: liveCursorSchema,
});

export type LiveCursorEntry = z.infer<typeof liveCursorEntrySchema>;

export type LiveSnapshot<T> = {
  generation: number;
  sequence: number;
  timestamp: number;
  data: T;
};

export const liveUpdateSchema = z.object({
  generation: z.number().int().nonnegative(),
  baseSequence: z.number().int().nonnegative(),
  sequence: z.number().int().nonnegative(),
  timestamp: z.number().int().nonnegative(),
  /** Transport-opaque delta interpreted by the concrete live primitive. */
  delta: z.unknown(),
  /** IDs of client mutations whose effects this update contains. */
  mutationIds: z.array(z.string()).optional(),
});

export type LiveUpdate = z.infer<typeof liveUpdateSchema>;

export type LiveAttachmentErrorContext = {
  retrying: boolean;
};

export type LiveSubscribeOptions = {
  onGap?: () => void;
  onError?: (error: unknown, context: LiveAttachmentErrorContext) => void;
};

export interface LiveSource {
  snapshot(): LiveSnapshot<unknown> | Promise<LiveSnapshot<unknown>>;
  subscribe(
    cb: (update: LiveUpdate) => void,
    options?: LiveSubscribeOptions
  ): Unsubscribe | Promise<Unsubscribe>;
}

export const liveLogSnapshotDataSchema = z.object({
  baseOffset: z.number().int().nonnegative(),
  text: z.string(),
  truncated: z.boolean(),
});

export type LiveLogSnapshotData = z.infer<typeof liveLogSnapshotDataSchema>;

export const liveLogDeltaSchema = z.object({
  chunk: z.string(),
});

export type LiveLogDelta = z.infer<typeof liveLogDeltaSchema>;

export const eventStreamSnapshotDataSchema = z.object({});

export type EventStreamSnapshotData = z.infer<typeof eventStreamSnapshotDataSchema>;

export const eventStreamDeltaSchema = z.object({
  event: z.unknown(),
});

export type EventStreamDelta = z.infer<typeof eventStreamDeltaSchema>;

export type LiveJobState<P, R, E> =
  | {
      status: 'running';
      startedAt: number;
      progress: P[];
      progressCount: number;
    }
  | {
      status: 'succeeded';
      startedAt: number;
      finishedAt: number;
      progress: P[];
      result: R;
    }
  | {
      status: 'failed';
      startedAt: number;
      finishedAt: number;
      progress: P[];
      error?: E;
      cause?: SerializedError;
    }
  | {
      status: 'cancelled';
      startedAt: number;
      finishedAt: number;
      progress: P[];
    };
