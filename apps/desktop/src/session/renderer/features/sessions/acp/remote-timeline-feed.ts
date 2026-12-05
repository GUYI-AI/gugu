import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import type { SessionpageSessionEvent } from '@gugu/session-core/session-record/contract';
import { emptyAgentWatchTimeline, type AgentWatchTimeline } from '@/components/session-watch/agent-watch-store';
import { FOLDED } from '@/components/session-watch/folded-pages';
import { sessionStreamKey, sessionStreams, type SessionStreamState } from '@/components/session-watch/timeline-cache';
import { followSessionStream, type TimelineStreamClient } from '@/components/session-watch/session-stream';
import { sessionpageSessionTimelineChannel } from '@shared/core/session-timeline/sessionTimelineEvents';
import { onMachineEvent, rpcOn } from '@renderer/lib/ipc';
import { machineLinkState, onMachineReconnected, subscribeMachineLink } from '@renderer/lib/machine-clients';
import { value, type TimelineFeed } from './acp-timeline-feed';

/** The stream's failure with its code: an unreachable machine stays a lost line the page reopens on (acp-load-error). */
function streamError(stream: SessionStreamState): Error {
  return Object.assign(new Error(stream.error ?? 'timeline unavailable'), stream.errorCode ? { code: stream.errorCode } : {});
}

/** That machine's timeline through this window's line to it (`rpcOn`), trimmed for the wire (`transport-trim`). */
function machineTimeline(machine: string): TimelineStreamClient {
  const host = rpcOn(machine).sessionTimeline;
  return {
    pages: { older: 100, lean: FOLDED },
    keeps: true,
    fetchSnapshot: (_device, conversationId, limit, lean) => value(host.sessionSnapshot({ conversationId, limit, trim: true, lean })),
    fetchOlder: (_device, conversationId, beforeTurnId, limit, lean) => value(host.sessionOlder({ conversationId, beforeTurnId, limit, trim: true, lean })),
    fetchAfter: (_device, conversationId, cursor, lean) => value(host.sessionAfter({ conversationId, cursor, trim: true, terminalPatch: true, lean })),
    subscribeSession: (_device, conversationId, subscriptionId, cursor, lean) =>
      value(host.sessionSubscribe({ conversationId, subscriptionId, cursor, trim: true, terminalPatch: true, lean })),
    unsubscribeSession: (_device, subscriptionId) => host.sessionUnsubscribe({ subscriptionId }),
    subscribeSessionEvents: (_device, id, receive) => onMachineEvent<SessionpageSessionEvent>(machine,
      { name: `${sessionpageSessionTimelineChannel.name}.${id}` }, (event) => receive(event.result)),
    // Open again = that machine dropped this window's subscriptions with the old line: the stream subscribes again.
    // A handoff (the tunnel coming up after the cloud) replaces the window too, though the line never reads as down:
    // the new window is a reconnect (`onMachineReconnected`), ❌ only a change of `machineLinkState`.
    onLinkChange: (_device, changed) => {
      let open = machineLinkState(machine) === 'open';
      const stopLost = subscribeMachineLink(machine, () => {
        const now = machineLinkState(machine) === 'open';
        if (now === open) return;
        open = now;
        if (!now) changed(false);
      });
      const stopBack = onMachineReconnected(machine, () => {
        open = true;
        changed(true);
      });
      return () => {
        stopLost();
        stopBack();
      };
    },
  };
}

/**
 * The session page's history of a task on another machine: the session stream of that machine's session, the one the
 * page it opened on before its workspace was ready (and the phone) fills (`followSessionStream`). One copy per session:
 * when this page takes over from that one it continues from what that one held, ❌ reads the first page again. Pages
 * come folded (`folded-pages`); the stream re-subscribes after a lost line and reads a snapshot after a reset.
 */
export class RemoteTimelineFeed implements TimelineFeed {
  private readonly key: { deviceId: string; sessionId: string };
  private readonly client: TimelineStreamClient;
  private reader: ReturnType<typeof followSessionStream> | null = null;
  private stopWatch: (() => void) | null = null;
  /** Settles an open still waiting when the page closes (the store checks its own generation after it). */
  private abandon: (() => void) | null = null;

  constructor(
    sessionId: string,
    deviceId: string,
    private readonly changed: () => void,
    /** The stream could not read that machine's timeline (after its own retries). */
    private readonly failed: (error: unknown) => void,
  ) {
    this.key = { deviceId, sessionId };
    this.client = machineTimeline(deviceId);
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

  readonly fillHeld = (itemId: string): void => this.reader?.fillHeld(itemId);

  /** Follows the session's stream; settles once it holds a timeline (at once when the page before held one). */
  open(): Promise<void> {
    this.close();
    const reader = followSessionStream({ client: this.client, ...this.key, enabled: true }, this.failed);
    this.reader = reader;
    return new Promise((resolve, reject) => {
      let settled = false;
      let shown: AgentWatchTimeline | null = null;
      let error: string | null = null;
      this.abandon = () => { if (!settled) { settled = true; resolve(); } };
      const look = () => {
        const stream = this.stream;
        if (this.reader !== reader || !stream) return;
        if (stream.timeline !== shown && stream.timeline.cursor) {
          shown = stream.timeline;
          this.changed();
        }
        if (!settled && stream.phase !== 'loading') {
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

  /** The page before the oldest turn held, oldest first; empty at the top. */
  async older(): Promise<TranscriptTurn[]> {
    const reader = this.reader;
    const added = await reader?.older() ?? [];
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
