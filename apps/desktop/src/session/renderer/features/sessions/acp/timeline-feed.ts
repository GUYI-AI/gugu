import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import { emptyAgentWatchTimeline, type AgentWatchTimeline } from '@/components/session-watch/agent-watch-store';
import { hostTimeline } from '@/components/session-watch/host-timeline';
import { sessionStreamKey, sessionStreams, type SessionStreamState } from '@/components/session-watch/timeline-cache';
import { machineLinkState } from '@renderer/lib/machine-clients';
import { followSessionStream, sessionStreamSynced, type TimelineStreamClient } from '@/components/session-watch/session-stream';

// Give a connected host one short opening window to confirm or replace a cached tail.
// An offline reader sees the copy immediately. A slow link must not keep it hidden indefinitely.
const CACHE_WAIT_MS = 400;

/** The stream's failure with its code: an unreachable machine stays a lost line the page reopens on (acp-load-error). */
function streamError(stream: SessionStreamState): Error {
  return Object.assign(new Error(stream.error ?? 'timeline unavailable'), stream.errorCode ? { code: stream.errorCode } : {});
}

/** The stream key of a session on this computer as its own page reads it: whole pages, no kept copy. */
const THIS_COMPUTER = 'this-computer';

/**
 * A session page's history: the session's timeline, the one fold of its record (with the Gugu journal and the running
 * turn of its runtime) that every reader of a session uses, read through the session's stream (`followSessionStream`)
 * from the host it lives on — this computer's (`machine` null) or another machine's. Nothing here knows whether the
 * session runs, which agent it is, or how its pages come: the line says that (`hostTimeline`). The stream holds one
 * copy per session; it subscribes again after a lost line and reads a snapshot after a reset.
 */
export class TimelineFeed {
  private readonly key: { deviceId: string; sessionId: string };
  private readonly client: TimelineStreamClient;
  private reader: ReturnType<typeof followSessionStream> | null = null;
  private stopWatch: (() => void) | null = null;
  /** Settles an open still waiting when the page closes (the store checks its own generation after it). */
  private abandon: (() => void) | null = null;

  constructor(
    sessionId: string,
    machine: string | null,
    private readonly changed: () => void,
    /** The stream could not read the timeline (after its own retries). */
    private readonly failed: (error: unknown) => void,
  ) {
    this.key = { deviceId: machine ?? THIS_COMPUTER, sessionId };
    this.client = hostTimeline(machine);
  }

  private get stream(): SessionStreamState | undefined {
    return sessionStreams.get()[sessionStreamKey(this.key)];
  }

  get state(): AgentWatchTimeline {
    return (this.reader && this.stream?.timeline) || emptyAgentWatchTimeline();
  }

  get opened(): boolean {
    return this.state.cursor !== null;
  }

  get hasOlder(): boolean {
    return this.state.hasOlder;
  }

  /** Turns before the oldest held cannot be read now (`TimelineSnapshot.olderLost`). */
  get olderLost(): boolean {
    return this.state.olderLost === true;
  }

  readonly fillHeld = (itemId: string): void => this.reader?.fillHeld(itemId);

  /** An already followed timeline is ready immediately. A stored copy may predate the latest turn. */
  open(): Promise<void> {
    this.close();
    const reader = followSessionStream({ client: this.client, ...this.key, enabled: true }, this.failed);
    this.reader = reader;
    return new Promise((resolve, reject) => {
      let settled = false;
      let shown: AgentWatchTimeline | null = null;
      let error: string | null = null;
      let waiting = this.client.keeps && machineLinkState(this.key.deviceId) === 'open';
      let timer: ReturnType<typeof setTimeout> | undefined;
      this.abandon = () => {
        clearTimeout(timer);
        if (!settled) { settled = true; resolve(); }
      };
      const look = () => {
        const stream = this.stream;
        if (this.reader !== reader || !stream) return;
        if (!settled && waiting && stream.phase === 'ready' && stream.link !== 'lost' && !sessionStreamSynced(this.key)) {
          timer ??= setTimeout(() => { waiting = false; look(); }, CACHE_WAIT_MS);
          return;
        }
        if (stream.timeline !== shown && stream.timeline.cursor) {
          shown = stream.timeline;
          this.changed();
        }
        if (!settled && stream.phase !== 'loading') {
          clearTimeout(timer);
          settled = true;
          if (stream.phase === 'ready') resolve(); else reject(streamError(stream));
        } else if (settled && stream.error && stream.error !== error) this.failed(streamError(stream));
        error = stream.error;
      };
      this.stopWatch = sessionStreams.subscribe(look);
      look();
    });
  }

  catchUp(): Promise<void> {
    return this.reader?.catchUp() ?? Promise.resolve();
  }

  /** The page before the oldest turn held, oldest first; empty at the top. `until`: as far back as that turn (the stream's `older`). */
  async older(until?: string): Promise<TranscriptTurn[]> {
    const reader = this.reader;
    const added = await reader?.older(until) ?? [];
    return this.reader === reader ? added : [];
  }

  /** Stops reading the stream; the stream keeps its copy for the next reader of this session. */
  close(): void {
    this.abandon?.();
    this.abandon = null;
    this.stopWatch?.();
    this.stopWatch = null;
    this.reader?.detach();
    this.reader = null;
  }
}
