import type { PendingRequest, SessionTimeline } from '@gugu/session-core/session-record';
import type { SessionStateWatch } from './live-permissions';

export type TimelineEntry = {
  conversationId: string;
  timeline: SessionTimeline;
  refs: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  /**
   * 活运行时里那条「谁在等人回答、谁在排队」的订阅（只有 ACP 腿有）。
   * `disposed` 是给那场赛跑用的：接上来之前这份 entry 可能已经被拆了。
   */
  pendingWatch: SessionStateWatch | null;
  /**
   * Settles once the live runtime's first reading of this session (running turn, reply, runtime state) is in the timeline
   * (`watchSessionState`'s `onRead`). Absent: nothing live is read into it (a stand-in, a terminal session).
   */
  liveRead?: Promise<void>;
  /** What the live runtime last reported waiting (an ACP session's own approvals); the host's asks are added to it (D-31). */
  runtimeRequests: readonly PendingRequest[];
  disposed: boolean;
  /**
   * 没有记录可读时的替身(见 stand-in-timeline.ts)。它**不进缓存**:真记录一出现,下一次 acquire
   * 就该开真时间线,而缓存里的替身会把它挡住。用完即拆。
   * `firstMessage` = the first message this stand-in carries (null = none): it is read once, when the stand-in is made,
   * so a viewer follows the session (`standInOutdated`) when what a stand-in made now would carry differs.
   */
  standIn?: { firstMessage: string | null };
  /** Stops keeping the session index current from this timeline (`followSessionIndex`). */
  stopIndex?: () => void;
  /** Stops the host feeds this timeline follows (inserts, life, settled turns; `live-feed.ts`). */
  stopLive?: () => void;
  /**
   * A pty session's record as its row named it when this opened, followed when the row moves on (@@@record-moved).
   * Absent: a stand-in, or an ACP session, whose journal names its records.
   */
  row?: { providerSessionId: string | null; recordPath?: string };
  /** Out of the cache (the row moved to another record, its fold failed); disposed when its last holder lets go. */
  evicted?: boolean;
  /**
   * Opened for one read and held by nobody else since (a batch of previews, `once`): disposed when its last holder lets
   * go, not kept for the idle minute that a page refresh or switch comes back within.
   */
  once?: boolean;
};

export const entries = new Map<string, TimelineEntry>();
