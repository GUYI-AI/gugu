import type { AgentState, TranscriptItem, TranscriptTurn } from '@gugu/session-core/acp';
import {
  learnable,
  type FoldChange,
  type HeardInput,
  type HearInput,
  type Settlement,
  type TurnFeed,
} from '@gugu/session-core/session-record';
import type { HostTurnEnds } from '@gugu/session-core/session-record/host-turn-end';
import type { JournalMissing } from '@gugu/session-core/session-record';
import type { FeedCall, FeedPush, FoldMessage } from './fold-protocol';

type ToolImage = NonNullable<Awaited<ReturnType<TurnFeed['readToolImage']>>>;
type Link = { post(message: FoldMessage): void; call(feed: number, call: FeedCall): Promise<unknown>; close(feed: number): Promise<void> };

/**
 * A session's fold in the fold process (`fold-worker.ts`), as the main thread's timeline reads it (`createFeedTimeline`):
 * its tail held here as the process last pushed it, everything else asked for. The process reads both sources and keeps
 * the turns; this side holds only the tail (@@@one-fold).
 */
export class FoldFeed implements TurnFeed {
  epoch = '';
  storedCount = 0;
  lostCount = 0;
  agents: readonly AgentState[] = [];
  private ends: readonly (number | null)[] = [];
  private held = new Map<string, TranscriptTurn>();
  private tailValue: readonly TranscriptTurn[] = [];
  private questionMap = new Map<string, Settlement>();
  private recent: readonly { id: string; name: string; at: number }[] = [];
  private waiting = false;
  private journalKeys = new Set<string>();
  private missing: readonly JournalMissing[] = [];
  private partial: readonly string[] = [];
  private listeners = new Set<(change: FoldChange) => void>();
  private learned = '';
  private disposed = false;

  constructor(readonly id: number, opened: FeedPush, private readonly link: Link, private readonly hostEnds?: HostTurnEnds) {
    this.apply(opened, true);
  }

  /** What the process pushed: the fold changed, or started over. */
  receive(push: FeedPush): void {
    if (this.disposed) return;
    this.apply(push, !!push.change.reset);
    for (const listener of [...this.listeners]) listener(push.change);
  }

  private apply(push: FeedPush, whole: boolean): void {
    this.epoch = push.epoch;
    this.storedCount = push.storedCount;
    this.lostCount = push.lostCount;
    this.ends = push.segmentEnds;
    const next = new Map<string, TranscriptTurn>();
    for (const turn of push.turns) next.set(turn.id, turn);
    for (const id of push.order) if (!next.has(id)) {
      const kept = this.held.get(id);
      if (!kept) throw new Error(`fold feed ${this.id}: turn ${id} was never sent`);
      next.set(id, kept);
    }
    this.held = next;
    this.tailValue = push.order.map((id) => next.get(id)!);
    if (whole) this.questionMap = new Map();
    for (const question of push.questions) this.questionMap.set(question.itemId, question);
    this.recent = push.recentActions;
    this.agents = push.agents;
    this.waiting = push.awaiting;
    if (push.journalKeys) this.journalKeys = new Set(push.journalKeys);
    this.missing = push.missing;
    this.partial = push.partial;
  }

  tail(): readonly TranscriptTurn[] { return this.tailValue; }

  turns(from: number, to: number): Promise<TranscriptTurn[]> {
    return this.ask({ turns: { from, to } }) as Promise<TranscriptTurn[]>;
  }

  outline(from: number, to: number): Promise<TranscriptTurn[]> {
    return this.ask({ outline: { from, to } }) as Promise<TranscriptTurn[]>;
  }

  async place(name: string, below?: number): Promise<number | undefined> {
    return await this.ask({ place: { name, ...(below === undefined ? {} : { below }) } }) as number | null ?? undefined;
  }

  began(index: number): Promise<{ seq: number; from: number | null }[]> {
    return this.ask({ began: index }) as Promise<{ seq: number; from: number | null }[]>;
  }

  hear(inputs: readonly HearInput[]): Promise<HeardInput[]> {
    return this.ask({ hear: inputs }) as Promise<HeardInput[]>;
  }

  segmentEnds(): readonly (number | null)[] { return this.ends; }

  questions(): ReadonlyMap<string, Settlement> { return this.questionMap; }

  recentActions() { return this.recent; }

  readToolImage(itemId: string, index: number): Promise<ToolImage | null> {
    return this.ask({ toolImage: { itemId, index } }) as Promise<ToolImage | null>;
  }

  async readRecordedPicture(item: TranscriptItem, index: number): Promise<ToolImage | null> {
    const toolCallId = 'toolCallId' in item ? item.toolCallId : undefined;
    if (typeof toolCallId !== 'string') return null;
    return await this.ask({ recordedPicture: { toolCallId, index } }) as ToolImage | null;
  }

  /** The tail's copy of a runtime turn's call, by its call id, newest turn first (`TurnFold.recordedCall`). */
  recordedCall(item: TranscriptItem): TranscriptItem | undefined {
    const callId = 'toolCallId' in item ? item.toolCallId : undefined;
    if (typeof callId !== 'string') return undefined;
    for (let index = this.tailValue.length - 1; index >= 0; index -= 1) {
      const copy = findCall(this.tailValue[index]!.items, callId, item);
      if (copy) return copy;
    }
    return undefined;
  }

  /** The process sends a picture's ref only when it can read it back (`fold-worker.ts`). */
  holdsPictures(copy: TranscriptItem): boolean {
    return 'imageRefs' in copy && !!copy.imageRefs?.length;
  }

  subscribe(listener: (change: FoldChange) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async catchUp(): Promise<void> { await this.ask({ catchUp: true }); }

  awaiting(): boolean { return this.waiting; }

  hostEndsChanged(): void {
    if (this.hostEnds && !this.disposed) this.link.post({ feed: this.id, hostEnds: this.hostEnds.read() });
  }

  journaled(key: string): boolean { return this.journalKeys.has(key); }

  missingRefs(): readonly JournalMissing[] { return this.missing; }

  partialLines(): readonly string[] { return this.partial; }

  /** Sent only when what the fold learns from it changed: the runtime's turn is a new object with nearly every token. */
  learn(turn: TranscriptTurn): void {
    if (this.disposed) return;
    const learned = learnable(turn);
    const said = JSON.stringify(learned);
    if (said === this.learned) return;
    this.learned = said;
    this.link.post({ feed: this.id, learn: learned });
  }

  /** Settles once the process closed this feed: when it was the fold's last, the fold wrote all it will. */
  dispose(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.disposed = true;
    this.listeners.clear();
    return this.link.close(this.id);
  }

  private ask(call: FeedCall): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error(`fold feed ${this.id} is closed`));
    return this.link.call(this.id, call);
  }
}

function findCall(items: readonly TranscriptItem[], callId: string, not: TranscriptItem): TranscriptItem | undefined {
  for (const item of items) {
    if (item !== not && 'toolCallId' in item && item.toolCallId === callId) return item;
    if (item.kind === 'tool-group') {
      const found = findCall(item.children, callId, not);
      if (found) return found;
    }
  }
  return undefined;
}
