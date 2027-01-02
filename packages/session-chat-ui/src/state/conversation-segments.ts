import { itemHeld } from '@gugu/session-core/session-record/held-turn';
import { ranFrom } from '@gugu/session-core/session-record/runtime-turn';
import { hookSpeakerOfNotice } from '@gugu/session-core/acp';
import { toolCallName } from '@gugu/session-core/acp/client';
import { isQuestionOrPlanToolName } from '@gugu/session-core/session-record/question-tools';
import { drawsFigure } from '@session-chat/core/markdown/figure-kinds';
import { processHookNotice } from '@session-chat/lib/hook-notice';
import type { ChatItem, ChatMessage, TranscriptItem, TranscriptTurn } from '@session-chat/model';
import { turnProcessId } from './turn-fold';
import { turnOutputs } from './turn-outputs';

type ConversationSegment = {
  kind: 'segment';
  id: string;
  items: ChatItem[];
  startedAt?: number;
  endedAt?: number;
  live: boolean;
  idleMs: number;
  /** The idle stretch before a continued turn (#2587). Final as soon as the turn resumes, so it counts while live too. */
  resumedIdleMs: number;
  /**
   * A line a woken run continued opens and closes under keys of its own (#2587): one while that run goes (its own key
   * reads inverted while live, `turnProcessExpanded`, so the line would flip at the wake and again at the end), and a
   * fresh one once it is over, so the finished line is closed whatever the reader did while it was still going (owner
   * 2026-11-13:「你跑完怎么不合起来」). Opened after it finished, it stays open until another wake continues it.
   */
  toggleId?: string;
  fullReply?: true;
};
type ConversationBlock = { kind: 'input'; item: ChatItem } | ConversationSegment;

/**
 * A finished subagent, a finished background command and a context compaction are part of the agent's own work:
 * they continue the segment they land in and never open a new one (owner 2026-11-13, #2587:「三类消息之前是会创建
 * 新的气泡段落，现在是接续之前气泡段落」). They fold into the process like any step. A failed compaction keeps its
 * own row: the user has to see that nothing was compacted.
 */
function continuesConversationSegment(item: ChatItem): boolean {
  return item.kind === 'subagent-done-tool-call' || item.kind === 'background-command-done-tool-call'
    || (item.kind === 'compaction' && item.status !== 'failed');
}

/** The first item of a continuation records its idle stretch and the rows left out of a folded page. */
type Resume = { idle: number; turnId: string; held: string[] };
type ContinuedTurn = TranscriptTurn & { resumedAfterIdle?: ReadonlyMap<string, Resume> };

/** Index once before splitting work into process lines. A steer may move a held row to a different line. */
export function continuedSteps(turn: ContinuedTurn) {
  if (!turn.resumedAfterIdle) return;
  const owners = new Map<string, string>();
  for (const { turnId, held } of turn.resumedAfterIdle.values()) {
    for (const id of held) owners.set(id, turnId);
  }
  if (!owners.size) return;
  return (items: readonly ChatItem[]) => {
    const first = new Map<string, string>();
    for (const { id } of items) {
      const owner = owners.get(id);
      if (owner !== undefined && !first.has(owner)) first.set(owner, id);
    }
    return first.size ? [...first.values()] : undefined;
  };
}

export type ContinuedTurnCache = WeakMap<TranscriptTurn, WeakMap<TranscriptTurn, ContinuedTurn>>;

/**
 * A turn the agent opened by itself because one of its tasks finished (or its context was compacted) carries on the
 * turn before it (#2587). Turns opened by people — the owner, an A2A or group delivery, a schedule — still split
 * (owner:「A2A 消息或者用户消息造成的分割，还是会分割消息气泡」).
 *
 * A task that finishes while the turn before is still going is recorded in that turn; the turn the agent opens
 * afterwards to answer it starts with its own work, not with the completion (mac1 real window 2026-11-13: a 3 s
 * command finished inside a 12 s turn and its wake opened a second segment). That turn carries on too.
 */
function continuesPreviousTurn(turn: TranscriptTurn, previous: TranscriptTurn | undefined): boolean {
  if (turn.initiator !== 'agent' || (turn.trigger !== undefined && turn.trigger.kind !== 'agent')) return false;
  const first = (turn.items as readonly ChatItem[])[0];
  if (first === undefined) return false;
  if (continuesConversationSegment(first)) return true;
  // An owner notification is a turn of its own the agent's send writes (trigger `agent` too), not a wake.
  return turn.trigger?.kind === 'agent' && !(first.kind === 'message' && first.ownerNotification)
    && previous !== undefined && leaves(previous.items as readonly ChatItem[]).some(item =>
      item.kind === 'subagent-done-tool-call' || item.kind === 'background-command-done-tool-call');
}

// A continuation reopens the process line, but only its own steps can still be running.
export function inLatestTurn(turn: ContinuedTurn, id: string): boolean {
  if (!turn.resumedAfterIdle?.size) return true;
  for (let i = turn.items.length - 1; i >= 0; i--) {
    const item = turn.items[i]!;
    if (item.id === id) return true;
    if (turn.resumedAfterIdle.has(item.id)) return false;
  }
  return false;
}

/** Only a cleanly finished turn is continued: a stopped or failed one keeps its own ending. */
function canBeContinued(turn: TranscriptTurn): boolean {
  return turn.outcome === undefined || turn.outcome.kind === 'done';
}

/** `turn` appended to `previous`: one turn under `previous`'s id, so its process line, fold state and anchors stay put. */
function joinContinuedTurn(previous: ContinuedTurn, turn: TranscriptTurn): ContinuedTurn {
  const resumed = ranFrom(turn);
  const idle = previous.endedAt !== undefined && resumed !== undefined ? Math.max(0, resumed - previous.endedAt) : 0;
  const resumedAfterIdle = new Map(previous.resumedAfterIdle);
  const held = leaves(turn.items).filter(item => itemHeld(item as TranscriptItem)).map(item => item.id);
  resumedAfterIdle.set(turn.items[0].id, { idle, turnId: turn.id, held });
  const terminals = previous.terminals || turn.terminals ? [...(previous.terminals ?? []), ...(turn.terminals ?? [])] : undefined;
  const { endedAt: _endedAt, outcome: _outcome, ...rest } = previous;
  return {
    ...rest,
    items: [...previous.items, ...turn.items],
    ...(turn.endedAt !== undefined ? { endedAt: turn.endedAt } : {}),
    ...(turn.outcome !== undefined ? { outcome: turn.outcome } : {}),
    ...(terminals ? { terminals } : {}),
    resumedAfterIdle,
  };
}

/**
 * While a continued turn runs, the committed turns it continues move into the live tier with it, so the process line
 * already on screen is the one that turns live again — ❌ a second line that only merges once the run ends.
 * The committed tier gives the run back when the turn commits (its tail then appends as one joined turn).
 */
export function withContinuedActiveTurn<T extends { committed: readonly TranscriptTurn[]; active: TranscriptTurn | null }>(projected: T): T {
  const { committed, active } = projected;
  if (!active || committed.length === 0 || !canBeContinued(committed[committed.length - 1]!) || !continuesPreviousTurn(active, committed[committed.length - 1])) return projected;
  let start = committed.length - 1;
  while (start > 0 && continuesPreviousTurn(committed[start]!, committed[start - 1]) && canBeContinued(committed[start - 1]!)) start--;
  const run = joinContinuedTurns(committed.slice(start));
  if (run.length !== 1) return projected;
  return { ...projected, committed: committed.slice(0, start), active: joinContinuedTurn(run[0]!, active) };
}

/** Folds every continued turn into the turn it continues (see `continuesPreviousTurn`). */
export function joinContinuedTurns(turns: readonly TranscriptTurn[], cache?: ContinuedTurnCache): ContinuedTurn[] {
  const out: ContinuedTurn[] = [];
  for (const turn of turns) {
    const previous = out.at(-1);
    if (previous !== undefined && canBeContinued(previous) && continuesPreviousTurn(turn, previous)) {
      // Both immutable inputs own the projected segment; unrelated history edits keep its identity.
      let joins = cache?.get(previous);
      if (!joins && cache) cache.set(previous, joins = new WeakMap());
      let joined = joins?.get(turn);
      if (!joined) { joined = joinContinuedTurn(previous, turn); joins?.set(turn, joined); }
      out[out.length - 1] = joined;
    } else out.push(turn);
  }
  return out;
}

function conversationSpoken(item: ChatItem): item is ChatMessage {
  return item.kind === 'message' && item.role === 'assistant' && !!item.text.trim()
    && !processHookNotice(item);
}

/** Authentic event clocks only. Older provider replays deliberately have no wall clock. */
function conversationEventAt(item: ChatItem): number | undefined {
  if ('at' in item && typeof item.at === 'number') return item.at;
  if (item.kind === 'compaction') return item.unclockedStart ? undefined : item.startedAt;
  return undefined;
}

function leaves(items: readonly ChatItem[]): ChatItem[] {
  return items.flatMap(item => item.kind === 'tool-group' ? leaves(item.children) : [item]);
}

/**
 * A step still unfinished when the person spoke. It stays under their words once it finishes and after a reload, which
 * its recorded completion time shows; a finished record without one stays where it was. A step that makes a picture or
 * a file keeps its place, where its tile is.
 */
function outlives(item: ChatItem, at: number | undefined, turn: TranscriptTurn, active: boolean): boolean {
  // An incoming message can be inserted before the harness takes it. The ongoing
  // compaction is the live step below that message, not a second run of work.
  if (item.kind === 'compaction') return active && item.status === 'in_progress' && inLatestTurn(turn, item.id);
  if (at === undefined || !('toolCallId' in item) || turnOutputs([item], [], null, turn.id, turn.id, true)) return false;
  const completedAt = 'completedAt' in item ? item.completedAt : undefined;
  return completedAt !== undefined ? completedAt > at : active && 'status' in item && item.status === 'running';
}

type Steer = { block: ConversationBlock; id: string; at: number | undefined; moved: ChatItem[] };

function placeMovedSteps(blocks: ConversationBlock[], { block, id, at, moved }: Steer, turn: TranscriptTurn, active: boolean): void {
  if (!moved.length) return;
  const index = blocks.indexOf(block) + 1;
  const finishedAt = at === undefined ? undefined : Math.max(at, ...moved.map(item => ('completedAt' in item ? item.completedAt : undefined) ?? at));
  const next = blocks[index];
  if (next?.kind === 'segment') {
    next.items = [...moved, ...next.items];
    if (next.endedAt !== undefined && finishedAt !== undefined) next.endedAt = Math.max(next.endedAt, finishedAt);
  } else {
    const last = index === blocks.length;
    blocks.splice(index, 0, { kind: 'segment', id: `${turnProcessId(turn.id)}@${id}`, items: moved, live: active && last,
      idleMs: 0, resumedIdleMs: 0, startedAt: at, endedAt: !active && last ? turn.endedAt ?? finishedAt : finishedAt });
  }
}

/** Moves each step that outlived what the person said from the line above it to the line under the last such message. */
function followSteers(blocks: ConversationBlock[], turn: TranscriptTurn, active: boolean): void {
  const steers = blocks.flatMap<Steer>(block => {
    if (block.kind !== 'input' || block.item.kind !== 'message' || block.item.role !== 'user') return [];
    const at = conversationEventAt(block.item);
    return [{ block, id: block.item.id, at, moved: [] }];
  });
  if (!steers.length) return;
  // Only the lines emptied here go: a turn that failed or was stopped keeps an empty line to say so.
  const emptied = new Set<ConversationBlock>();
  for (const [index, block] of blocks.entries()) {
    if (block.kind !== 'segment') continue;
    const below = steers.filter(steer => blocks.indexOf(steer.block) > index);
    const had = block.items.length;
    block.items = block.items.filter(item => {
      const steer = below.findLast(candidate => outlives(item, candidate.at, turn, active));
      steer?.moved.push(item);
      return !steer;
    });
    if (had && !block.items.length) emptied.add(block);
  }
  for (const steer of steers) placeMovedSteps(blocks, steer, turn, active);
  // A line that held only such steps has nothing left to show.
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index]!;
    if (emptied.has(block) && block.kind === 'segment' && !block.items.length && !block.live) blocks.splice(index, 1);
  }
}

/**
 * The replay prototype's render/closeSeg, before choosing any reply. Never split only
 * the process after choosing a turn-wide reply: that moves pre-steer words below the input.
 * Successful send projections are inserted next to their calls by withSentReplies.
 */
export function planConversationSegments(turn: TranscriptTurn, active: boolean): ConversationBlock[] {
  const blocks: ConversationBlock[] = [];
  let segment: ConversationSegment | undefined;
  const from = turn.sending ? undefined : ranFrom(turn);
  let startedAt = from;
  let boundary: string | undefined;
  let hadSegment = false;
  let pendingInput = false;
  let compactedAt: number | undefined;
  let previousAt: number | undefined;
  let pendingStop: { owner: ConversationSegment; items: ChatItem[] } | undefined;
  let resumedIdle = 0;
  let resumedAt: string | undefined;
  let resumed: { segment: ConversationSegment; at: string } | undefined;
  const open = (): ConversationSegment => {
    if (!segment) {
      segment = { kind: 'segment', id: boundary ? `${turnProcessId(turn.id)}@${boundary}` : turnProcessId(turn.id),
        items: [], live: false, idleMs: 0, resumedIdleMs: 0, ...(startedAt !== undefined ? { startedAt } : {}) };
      blocks.push(segment);
      hadSegment = true;
    }
    return segment;
  };
  const close = (at: number | undefined, id: string) => {
    // The boundary starts the next segment; it is not work performed by the old one.
    // Prototype render() measures a closed segment through its last agent event.
    segment = undefined;
    previousAt = undefined;
    startedAt = at;
    boundary = id;
  };
  // How far each line has been looked through for a drawing: lines only grow at their end while the turn is read, so
  // every item is looked at once, whichever way it joined (a step, a Stop hook, an empty reply moved back).
  const looked = new WeakMap<ConversationSegment, number>();
  const holdsDrawing = (line: ConversationSegment) => {
    let next = looked.get(line) ?? 0;
    for (; next < line.items.length; next++) {
      const part = line.items[next]!;
      if (conversationSpoken(part) && drawsFigure(part.text)) break;
    }
    looked.set(line, next);
    return next < line.items.length;
  };
  const finishStop = (continueAt?: number, split = false) => {
    if (!pendingStop) return;
    const { owner, items } = pendingStop;
    pendingStop = undefined;
    if (split && owner.items.length) {
      close(conversationEventAt(items[0]) ?? continueAt, items[0].id);
      open().items.push(...items);
    } else {
      owner.items.push(...items);
      segment = owner;
    }
  };
  for (const item of leaves(turn.items as readonly ChatItem[])) {
    if ('parentToolCallId' in item && item.parentToolCallId) continue;
    const at = conversationEventAt(item);
    if (item.kind === 'compaction') {
      compactedAt = item.completedAt ?? (item.unclockedStart || item.durationMs === undefined ? undefined : item.startedAt + item.durationMs);
    } else if (item.kind !== 'message' || item.role !== 'user') {
      compactedAt = undefined;
    }
    const hook = processHookNotice(item);
    if (hook?.hookName === 'Stop') {
      // A send may have closed before an empty last message. At this Stop boundary
      // that message belongs to the sent reply, not to a new empty Stop owner.
      const beforeEmpty = blocks.at(-2);
      if (segment?.items.length && segment.items.every(part => part.kind === 'message' && part.role === 'assistant'
        && !part.text.trim()) && beforeEmpty?.kind === 'segment'
        && beforeEmpty.items.some(part => part.kind === 'message' && (part.id.includes(':sent:') || part.ownerNotification))) {
        beforeEmpty.items.push(...segment.items);
        blocks.pop();
        segment = beforeEmpty;
      }
      const previous = blocks.at(-1);
      const owner = pendingStop?.owner ?? segment ?? (previous?.kind === 'segment' && !pendingInput ? previous : open());
      if (owner.items.some(conversationSpoken)) owner.fullReply = true;
      if (pendingStop) pendingStop.items.push(item);
      else pendingStop = { owner, items: [item] };
      continue;
    }
    const resume = (turn as ContinuedTurn).resumedAfterIdle?.get(item.id);
    if (resume !== undefined) { resumedIdle += resume.idle; resumedAt = item.id; }
    const activity = item.kind === 'thinking' || conversationSpoken(item) || ('toolCallId' in item
      && item.kind !== 'subagent-done-tool-call' && item.kind !== 'background-command-done-tool-call');
    const boundaryItem = (item.kind === 'message' && item.role === 'user') || item.kind === 'context-reset'
      || (item.kind === 'compaction' && !continuesConversationSegment(item));
    if (pendingStop && !activity && !boundaryItem) { pendingStop.items.push(item); continue; }
    finishStop(at, activity);
    // Work after a drawing starts a new line, so the drawing stays this one's reply instead of folding into it.
    if (activity && segment && holdsDrawing(segment)) close(at, item.id);
    if (item.kind === 'message' && item.role === 'user') {
      // Later completion updates to an earlier tool cannot extend the sealed process clock.
      if (segment && at !== undefined) segment.endedAt = at;
      // Enqueue time is not work time while the provider is still compacting.
      const since = hadSegment ? at : from;
      close(compactedAt === undefined ? since : Math.max(compactedAt, at ?? compactedAt), item.id);
      if (!hadSegment) boundary = undefined;
      blocks.push({ kind: 'input', item });
      pendingInput = true;
      continue;
    }
    // An answered approval card stands on its own; the call it answered goes on in the next line of work.
    if ('toolCallId' in item && item.approval) {
      // The line above ends where the card was raised: it may hold thinking only, which carries no clock of its own.
      if (segment && at !== undefined) segment.endedAt = at;
      close(at, item.id);
      blocks.push({ kind: 'input', item: { kind: 'approval-receipt', id: `${item.id}:approval`, call: item } });
    }
    const question = 'toolCallId' in item && isQuestionOrPlanToolName(toolCallName(item));
    // Context and engine boundaries keep their chronological place outside process folds.
    if (question || boundaryItem || (item.kind === 'session-notice' && item.code !== 'provider-notice' && !hookSpeakerOfNotice(item))) {
      close(at, item.id);
      blocks.push({ kind: 'input', item });
      pendingInput = false;
      continue;
    }
    const current = open();
    current.resumedIdleMs += resumedIdle;
    resumedIdle = 0;
    if (resumedAt !== undefined) { resumed = { segment: current, at: resumedAt }; resumedAt = undefined; }
    // A provider warning can arrive during an active retry. Only a hook notice marks idle time here.
    if (hook && item.kind === 'session-notice' && at !== undefined && previousAt !== undefined) current.idleMs += Math.max(0, at - previousAt);
    current.items.push(item);
    current.endedAt = 'completedAt' in item ? item.completedAt ?? at : at;
    previousAt = at;
    pendingInput = false;
    if (item.kind === 'message' && (item.id.includes(':sent:') || item.ownerNotification)) close(at, item.id);
  }
  finishStop();
  if (segment) {
    segment.live = active;
    // A wake held after a Stop hook so far rests in the line that hook belongs to.
    if (resumedAt !== undefined) resumed = { segment, at: resumedAt };
    if (resumed?.segment === segment) segment.toggleId = `${segment.id}~${resumed.at}${active ? '' : ':ended'}`;
    // Message.at is the first streamed chunk; the turn's completion is the authentic final clock.
    if (!active && turn.endedAt !== undefined) segment.endedAt = turn.endedAt;
  } else if (pendingInput && !active && (turn.outcome?.kind === 'error' || (turn.outcome?.kind === 'cancelled' && turn.outcome.reason !== 'interrupted_for_message')) && startedAt !== undefined && turn.endedAt !== undefined) {
    // A turn can end before its first step. A startup failure never opened this turn.
    // A turn stopped to take a new message is not one: that message is the next turn's to answer.
    open().endedAt = turn.endedAt;
  } else if (active && pendingInput && blocks.at(-1)?.kind === 'input') {
    // A real steer has arrived, but no subsequent event yet: one process line, no empty body.
    open().live = true;
  } else if (active && blocks.at(-1)?.kind === 'segment' && boundary?.includes(':sent:')) {
    // A send closed the last segment and the next step has not arrived yet: the run is still on that line.
    (blocks.at(-1) as ConversationSegment).live = true;
  }
  if (active && !blocks.length) open().live = true;
  followSteers(blocks, turn, active);
  return blocks;
}
