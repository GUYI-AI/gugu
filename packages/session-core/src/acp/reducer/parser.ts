import { findEntityOwner } from './entity-owner';
import { messageEntityId } from './ids';
/** Stateful projection of domain events. Protocol decoding belongs to transport/history ingress. */

import type { AgentState } from '../models/agents';
import type { SessionConfigState, SessionUsage } from '../models/config';
import type { SessionPlans } from '../models/plan';
import type { TranscriptItem, TranscriptTurn, TranscriptTurnOutcome } from '../models/turns';
import { UNRECORDED_PROMPT } from '../native-prompt-key';
import type { NormalizedEvent } from './normalized-event';
import { initialState, reduce, type ParserState } from './reducer';

export interface AcpTranscriptParserDeps {
  sessionId: string;
  /** Live runtimes supply a fresh identity per turn; bounded replay does not invent origins. */
  newTurnReference?: () => string;
  /** See `ReducerDeps.turnIndexBase`. */
  turnIndexBase?: number;
}

export type ReplayResult = {
  committed: TranscriptTurn[];
  active: TranscriptTurn | null;
  config: SessionConfigState;
  usage: SessionUsage | null;
  title: string | null;
  agents: AgentState[];
  plan: SessionPlans | null;
};

export type ReplayEntry = NormalizedEvent | { event: NormalizedEvent; ts?: number; at?: number };

export class AcpTranscriptParser {
  private state: ParserState;
  private deps: AcpTranscriptParserDeps;

  constructor(deps: AcpTranscriptParserDeps) {
    this.state = initialState();
    this.deps = { ...deps };
  }

  /** See `ReducerDeps.turnIndexBase`. */
  setTurnIndexBase(base: number): void {
    this.deps = { ...this.deps, turnIndexBase: base };
  }

  pushEvent(event: NormalizedEvent, at = Date.now()): void {
    this.state = reduce(this.state, { kind: 'event', event, at }, this.deps);
  }

  /** Reserve the echo's native stream position without publishing a second user entity. */
  reserveUserMessage(continueTurn: boolean): { turnId: string; afterItemId?: string } {
    if (!continueTurn || !this.state.transcript.active) {
      this.state = reduce(this.state, { kind: 'user_boundary', at: Date.now() }, this.deps);
    }
    const turn = this.state.transcript.active!;
    return { turnId: turn.id, afterItemId: turn.items.at(-1)?.id };
  }

  /** The receipt may locate an existing client entity in a different native foreground cycle. */
  placeUserMessage(event: Extract<NormalizedEvent, { kind: 'message' }>, position: { turnId: string; afterItemId?: string }): void {
    if (!event.messageId) throw new Error('A submitted user entity requires a message ID');
    const owner = this.entityOwner(event);
    if (!owner || owner.id === position.turnId) return;
    const id = messageEntityId(owner.id, { ...event, messageId: event.messageId });
    const message = owner.items.find(item => item.kind === 'message' && item.id === id)!;
    const update = (turn: TranscriptTurn): TranscriptTurn => {
      if (turn.id === owner.id) {
        const items = turn.items.filter(item => item !== message);
        return { ...turn, items, initiator: items.some(item => item.kind === 'message' && item.role === 'user') ? 'user' : 'agent' };
      }
      if (turn.id !== position.turnId) return turn;
      const offset = position.afterItemId ? turn.items.findIndex(item => item.id === position.afterItemId) + 1 : 0;
      return { ...turn, initiator: 'user', items: [...turn.items.slice(0, offset), message, ...turn.items.slice(offset)]
        .map((item, seq) => ({ ...item, seq })) };
    };
    this.state = { ...this.state, transcript: { committed: this.state.transcript.committed.map(update),
      active: this.state.transcript.active ? update(this.state.transcript.active) : null } };
  }

  /**
   * Native rows can finish individual parts of the same assistant message. The last boundary names
   * that message even when its row carried no visible content (an empty final thinking fragment).
   * After a failure its harness may try again from (`retries`), what the agent does next is that turn going on;
   * a compaction there is drawn in it and leaves it failed: the harness may stop after making room.
   */
  pushRecordEvent(event: NormalizedEvent, at: number, boundary: { messageId: string | null; retries: boolean }, turn?: { key: string; opens: boolean }): void {
    const { committed, active } = this.state.transcript;
    const last = committed.at(-1);
    const messageId = event.kind === 'thinking' || (event.kind === 'message' && event.role === 'assistant')
      ? event.messageId : null;
    const triedAgain = !active && boundary.retries && last?.outcome?.kind === 'error' && (messageId !== null || event.kind === 'tool_call' || event.kind === 'compaction');
    if (!active && last && (triedAgain || (messageId !== null && messageId === boundary.messageId))) {
      // Preserve the turn/item identities; its next native boundary supplies the final outcome/time.
      this.state = { ...this.state, transcript: { committed: committed.slice(0, -1), active: triedAgain ? { ...last, outcome: undefined } : last } };
    }
    this.state = reduce(this.state, { kind: 'event', event, at, ...(turn ? { turnKey: turn.key, opens: turn.opens } : {}) }, this.deps);
    if (triedAgain && event.kind === 'compaction') this.settleTurn(last!.outcome!, at);
  }

  /** The last turn failed and its harness tries again: that turn goes on. */
  goOnAfterFailure(): void {
    const { committed, active } = this.state.transcript;
    const last = committed.at(-1);
    if (!active && last?.outcome?.kind === 'error') this.state = { ...this.state, transcript: { committed: committed.slice(0, -1), active: { ...last, outcome: undefined } } };
  }

  hasEntity(event: NormalizedEvent): boolean {
    return this.entityOwner(event) !== undefined;
  }

  entityOwner(event: NormalizedEvent): TranscriptTurn | undefined {
    return findEntityOwner(this.state.transcript, event);
  }

  /** Drop a local submitted row only after a receipt identifies its native echo. */
  removeSubmittedMessage(messageId: string): void {
    const update = (turn: TranscriptTurn): TranscriptTurn => {
      const items = turn.items.filter(item => item.kind !== 'message'
        || !(item.id === messageId || item.id.endsWith(`:${messageId}`)));
      return items.length === turn.items.length ? turn : { ...turn, items,
        initiator: items.some(item => item.kind === 'message' && item.role === 'user') ? 'user' : 'agent' };
    };
    this.state = { ...this.state, transcript: { committed: this.state.transcript.committed.map(update),
      active: this.state.transcript.active ? update(this.state.transcript.active) : null } };
  }

  /**
   * Explicitly close the active transcript turn.
   * The foreground owner supplies the boundary; a prompt receipt does not.
   * No-op when there is no active turn.
   */
  endTurn(at = Date.now()): void {
    this.state = reduce(this.state, { kind: 'turn_end', at }, this.deps);
  }

  /** 已落定那一轮的迟到内容:折进最后一轮,❌ 不开新轮(见 `ReducerInput` 的 `tail`)。 */
  pushTail(event: NormalizedEvent, at = Date.now()): void {
    this.state = reduce(this.state, { kind: 'tail', event, at }, this.deps);
  }

  settleTurn(outcome: TranscriptTurnOutcome, at = Date.now(), foreground?: TranscriptTurn['foreground']): void {
    this.state = reduce(this.state, { kind: 'turn_end', outcome, at, ...(foreground ? { foreground } : {}) }, this.deps);
  }

  /**
   * 用更外一层边界上的说法替掉**刚落定的那一轮**的结局 —— 理由与守卫写在
   * `ReducerInput` 的 `turn_outcome_superseded` 上。没有活跃轮、上一轮是 error 才生效。
   */
  supersedeLastTurnOutcome(outcome: TranscriptTurnOutcome, at = Date.now()): void {
    this.state = reduce(this.state, { kind: 'turn_outcome_superseded', outcome, at }, this.deps);
  }

  beginReplay(at = Date.now()): void {
    this.state = reduce(this.state, { kind: 'replay_start', at }, this.deps);
  }

  endReplay(at = Date.now(), outcome?: TranscriptTurnOutcome): void {
    this.state = reduce(this.state, { kind: 'replay_end', at, ...(outcome ? { outcome } : {}) }, this.deps);
  }

  /**
   * Reset all slices to their initial state.
   */
  reset(): void {
    this.state = initialState();
  }

  /**
   * 把整份内部状态原样交出去 / 收回来。
   *
   * 用途只有一个：让宿主把一条会话**已经折算好的**时间线存到磁盘上，下次开同一条会话时
   * 直接装回来、只读文件新长出来的那一段 —— 而不是把几十 MB 的记录从头重放一遍
   * （一份 18MB 的 claude 记录重放一次实测 1.7 秒，那是手机上「打开一条会话要等」的最大一项）。
   *
   * `ParserState` 是纯数据（没有 Map / Set / Date / 函数），所以直接 JSON 存取即可。
   * ⚠️ 它是**内部**结构，不是对外契约：换了形状要连着存档版本号一起升，
   * 版本对不上就整份重放 —— ❌ 不许把一份老结构硬塞进新 reducer。
   */
  snapshotState(): ParserState {
    return this.state;
  }

  restoreState(state: ParserState): void {
    this.state = state;
  }

  /** Attach the native receipt to the exact client-submitted message. */
  setRevertAnchor(messageId: string, anchor: string, files = false): void {
    this.updateUserMessage(messageId, (item) => item.revertAnchor === anchor && !!item.revertFiles === files ? item
      : { ...item, revertAnchor: anchor, ...(files ? { revertFiles: true as const } : {}) });
  }

  /** The agent's own id for this submitted message (`guguNativeMessageId`): its record keeps the same id for it. */
  setNativeMessageId(messageId: string, nativeId: string): void {
    this.updateUserMessage(messageId, (item) => item._meta?.guguNativeMessageId === nativeId ? item
      : { ...item, _meta: { ...item._meta, guguNativeMessageId: nativeId } });
  }

  /** The agent keeps no record of this input (`UNRECORDED_PROMPT`); the host journals it when its turn commits. */
  markUnrecorded(messageId: string): void {
    this.updateUserMessage(messageId, (item) => item._meta?.[UNRECORDED_PROMPT] === true ? item
      : { ...item, _meta: { ...item._meta, [UNRECORDED_PROMPT]: true } });
  }

  private updateUserMessage(messageId: string, change: (item: Extract<TranscriptItem, { kind: 'message' }>) => TranscriptItem): void {
    const update = (turn: TranscriptTurn): TranscriptTurn => {
      let changed = false;
      const items = turn.items.map((item) => {
        if (item.kind !== 'message' || item.role !== 'user' || !(item.id === messageId || item.id.endsWith(`:${messageId}`))) return item;
        const next = change(item);
        if (next !== item) changed = true;
        return next;
      });
      return changed ? { ...turn, items } : turn;
    };
    this.state = { ...this.state, transcript: {
      committed: this.state.transcript.committed.map(update),
      active: this.state.transcript.active ? update(this.state.transcript.active) : null,
    } };
  }

  /** A cycle's native history boundary belongs to its inserted user messages. */
  setActiveRevertAnchor(anchor: string, files = false): void {
    const active = this.state.transcript.active;
    if (!active) return;
    const items = active.items.map(item => item.kind === 'message' && item.role === 'user'
      ? { ...item, revertAnchor: anchor, ...(files ? { revertFiles: true as const } : {}) } : item);
    this.state = { ...this.state, transcript: { ...this.state.transcript, active: { ...active, items } } };
  }

  /** The revert point on the newest committed message that has one. */
  lastRevertAnchor(): string | null {
    for (let turn = this.history.length - 1; turn >= 0; turn -= 1) {
      const items = this.history[turn]!.items;
      for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index]!;
        if (item.kind === 'message' && item.revertAnchor) return item.revertAnchor;
      }
    }
    return null;
  }

  /** Retain only the prefix before a provider-confirmed user message. */
  revertBefore(anchor: string): void {
    const index = this.history.findIndex((turn) => turn.items.some((item) =>
      item.kind === 'message' && item.revertAnchor === anchor));
    this.state = { ...this.state,
      transcript: { committed: index < 0 ? [] : this.history.slice(0, index), active: null },
      agents: [], plan: null, usage: null,
    };
  }

  /** The committed turns, replaced: a replay folded as history keeps what of it is history (`@@@replay-is-history`). */
  replaceHistory(turns: readonly TranscriptTurn[]): void {
    if (turns === this.state.transcript.committed) return;
    this.state = { ...this.state, transcript: { ...this.state.transcript, committed: [...turns] } };
  }

  /** All finalized, committed turns in chronological order. */
  get history(): readonly TranscriptTurn[] {
    return this.state.transcript.committed;
  }

  /** The in-flight turn, or null when the session is idle. */
  get activeTurn(): TranscriptTurn | null {
    return this.state.transcript.active;
  }

  /** Latest materialized session config (models / efforts / modes / commands). */
  get config(): SessionConfigState {
    return this.state.config;
  }

  /** Latest context-window usage, or null until the first usage_update arrives. */
  get usage(): SessionUsage | null {
    return this.state.usage;
  }

  /** Latest session title from session_info_update, or null. */
  get title(): string | null {
    return this.state.title;
  }

  get agents(): readonly AgentState[] {
    return this.state.agents;
  }

  get plan(): SessionPlans | null {
    return this.state.plan;
  }

  /**
   * Fold a finite iterable of domain events and return all four slices.
   *
   * The trailing active transcript turn (if any) is closed at EOF — there is
   * no stopReason available during replay. Config / usage / title are returned
   * as-of the last update seen.
   *
   * @param updates  Domain deltas with optional source timestamps.
   * @param deps     The projection identity.
   * @returns        { committed, active, config, usage, title }
   */
  static replay(updates: Iterable<ReplayEntry>, deps: AcpTranscriptParserDeps): ReplayResult {
    const parser = new AcpTranscriptParser(deps);
    let at = 0;

    parser.beginReplay(at);
    for (const entry of updates) {
      const event = 'kind' in entry ? entry : entry.event;
      at = 'kind' in entry ? at : (entry.at ?? entry.ts ?? at);
      parser.pushEvent(event, at);
      at += 1;
    }
    parser.endReplay(at);

    return {
      committed: [...parser.history],
      active: parser.activeTurn,
      config: parser.config,
      usage: parser.usage,
      title: parser.title,
      agents: [...parser.agents],
      plan: parser.plan,
    };
  }
}
