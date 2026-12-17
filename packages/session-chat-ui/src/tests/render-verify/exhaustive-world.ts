/**
 * Render-verify, display messages × timing: the world, the alphabet, the rules and the families.
 * No node imports: the state layer (display.exhaustive.test.ts) and the browser layer (display.browser.contract.test.tsx)
 * both drive it. Every order of a few events, through the real
 * code, judged by the spec's rules (GUYI-AI/gugu-dev product-docs/behavior/agent-dm-rendering/spec.md) after every event.
 *
 * Harness-free: the events are the timeline's own input (NormalizedEvent). The runtime's turn is built by the real
 * reducer (AcpTranscriptParser, as the session cell builds it) and handed to the real timeline (`syncActiveTurn`); the
 * record is the same events as RecordEntry through a hand-fed source; the host's queue goes through the host's
 * projection; the page through the chain ChatRoot runs, down to `flattenTier`'s rows. α reads the rv markers on those
 * rows (a person's message: `saidMarker`; every row a paragraph draws: `rvParagraph`).
 *
 * Output: .report/exhaustive.json (each rule's violations: count and the shortest event string). Report-only until the
 * unified fix: dev breaks rules the spec lists (§五).
 */
// The timeline's reducer writes with Immer patches: session-core registers the plugin for its own tests here.
import '../../../../session-core/vitest.setup';
import type { TranscriptTurn } from '@session-chat/model';
import { activeTurnWithInputs, projectPendingMessages, type PendingMessageProjectionCache, type PendingPrompt } from '@session-chat/state/pending-prompt';
import { withContinuedActiveTurn } from '@session-chat/state/conversation-segments';
import { flattenTier } from '@session-chat/state/flatten';
import { saidMarker } from '@session-chat/state/rv-marker';
import { defaultChatTranslator as translate } from '@session-chat/localization';
import { unit, type ItemSegmenter, type RenderUnit, type SegmentCtx } from '@session-chat/core/units';
import { AcpTranscriptParser } from '../../../../session-core/src/acp/reducer/parser';
import type { NormalizedEvent } from '../../../../session-core/src/acp/reducer/normalized-event';
import type { RecordEntry } from '../../../../session-core/src/session-record/contract';
import { createSessionTimeline } from '../../../../session-core/src/session-record/timeline';
import { drawnWith, InsertPlaces } from '../../../../session-core/src/session-record/inserts';
import { splitActiveTurn } from '../../../../session-core/src/session-record/runtime-turn';
import { handFedSource, timelineOptions } from '../../../../session-core/tooling/render-verify/hand-fed';
import { projectSessionPendingDeliveries } from '../../../../../apps/desktop/src/lib/agents/pendingSessionDeliveries';
import { lifeInserts, type LifeView } from '../../../../../apps/desktop/src/session/shared/core/sessions/session-life';

// ── The page's rows (flattenTier with one row per item, as folded-page.test.ts lays a conversation out) ────────────
const segmenters = new Proxy({}, { get: (_t, kind: string) => ({ kind, segment: (item: unknown) => [unit(kind, item as never, item as never, { key: 'self' })] }) }) as Record<string, ItemSegmenter>;
// Every fold revealed: a folded row is still on the page (spec.md §三 5: folding is not disappearing).
const ctx = (active: boolean, pending: ReadonlySet<string> = new Set()) => ({ actor: () => null, chatName: () => null, translate, agentConversation: true, active, expanded: () => true, revealAllFolds: true,
  isTurnProcessExpanded: () => true, pendingToolCallIds: () => pending, terminalSnapshot: () => null, plan: () => null, caches: {} }) as unknown as SegmentCtx;

/** One element on the page as α reads it: its id, its paragraph (agent output) or its message stage (a message). */
/** `insert`: a message that is not a person's (an approval request drawn on its own, between paragraphs). */
/** `outcome`: the row that says why a turn ended (stopped, failed): the reason its paragraph closed. */
export type Seen = { id: string; paragraph?: string; open?: boolean; stage?: string; size?: number; insert?: true; attachments?: number; twice?: true; outcome?: true };
export function alpha(rows: readonly RenderUnit[]): Seen[] {
  const out: Seen[] = [];
  const add = (row: RenderUnit) => {
    const data = row.data as { kind?: string; role?: string; text?: string; id?: string; conversationPart?: string } & Record<string, unknown>;
    if (data?.kind === 'turn-outcome') { out.push({ id: String(data.id), outcome: true }); return; }
    const said = data && data.role === 'user' ? saidMarker(data as never) : null;
    if (said) {
      const known = out.find((s) => s.id === said.id);
      if (known) known.twice = true;
      else out.push({ id: said.id, stage: said.stage, attachments: (data.attachments as unknown[] | undefined)?.length ?? 0 });
      return;
    }
    // An agent message (spec.md §一 ①): its words, a thinking, a tool call. The rows a paragraph draws around them
    // (its head, the process line, the reply's head) are the paragraph's chrome, not elements of their own.
    const message = data?.kind === 'message' ? data.conversationPart !== 'head' : data?.kind === 'thinking' || /tool-call$/.test(data?.kind ?? '');
    const size = typeof data?.text === 'string' ? data.text.length : undefined;
    // An A2A message is one element from the call that sends it to the copy of what it sent (`<call>:sent:<id>`).
    const own = String(data.id ?? row.itemId).replace(/:sent:[^:]+$/, '');
    if (message && out.some((s) => s.id === own)) return;
    if (message && row.rvParagraph) out.push({ id: own, paragraph: row.rvParagraph.id, open: row.rvParagraph.open, size });
    else if (message && data.role !== 'user') out.push({ id: own, insert: true, size });
  };
  const visit = (row: RenderUnit) => {
    for (const child of row.children ?? []) visit(child);
    if (!row.children?.length) add(row);
  };
  for (const row of rows) visit(row);
  return out;
}

// ── Events ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const HUMAN = 'user:22222222-2222-4222-8222-222222222222';
const envelope = (n: number) => `<gugu_delivery route="chat" chat="g-1" chat_kind="group" from="Ann" from_id="${HUMAN}" from_type="human" msg="msg:0000000${n}-0000-4000-8000-00000000000${n}">\n<![CDATA[question ${n}]]>\n  <arrival>reply with message_send</arrival>\n</gugu_delivery>`;
/** The person's prompt, with the client id the host stamps on what it sends (contract.ts `nativeInputIdentity`). */
const PROMPT: NormalizedEvent = { kind: 'message', role: 'user', messageId: 'u0', text: 'Please look at the CI failures', _meta: { guguClientMessageId: 'c0' } as never };

/** What I send while the agent runs (the person at this page). */
const MINE = 'and check the flaky one too';
const WORDS: Record<string, string> = { m1: MINE, m2: 'then rerun the suite' };

/** A letter of the alphabet: what it does to the world. */
export type Letter = 'T' | 'K' | 'W' | 'w' | 'G' | 'A' | 'g' | 'a' | 'E' | 'H' | 'U' | 'V' | 'S' | 'R' | 'I' | 'M' | 'F' | 'Y' | 'P' | 'Q' | 'X' | 'Z' | 'B' | 'N' | 'D' | 'O';
export const LETTER_NOTE: Record<Letter, string> = { T: 'a tool call starts', K: 'the tool call finishes', W: 'the first words appear', w: 'the words grow',
  G: 'a group delivery reaches the host (waiting)', A: 'the agent takes the delivery in',
  g: 'a second group delivery reaches the host', a: 'the agent takes the second delivery in', E: 'the turn ends', H: 'the record writes the turn (handover)',
  U: 'I queue a message while the agent works (waiting to be sent: not sent yet)', V: 'I queue a second one',
  S: 'I send a message (on its way to the host)', R: 'the host has my message (its receipt: receiving)', M: 'the agent takes my message in',
  O: 'I open the page again (refresh): it is drawn from the record alone',
  I: 'the host takes my inserted message in at once (accepted) and the runtime injects it into the running turn; the agent has not read it yet, so the record does not have it',
  F: 'my message fails', Y: 'I resend it in place (the host has it again)', P: 'the agent asks for approval', Q: 'I answer the approval',
  X: 'I stop the turn', Z: 'the turn fails with an error', B: 'I rewind to before my message',
  N: 'the agent sends a message to the group (an A2A message)', D: 'the send is done (the server gave its id)' };
const SEND = { kind: 'tool_call' as const, toolCallId: 's1', title: 'mcp__gugu__message_send', toolName: 'mcp__gugu__message_send', toolKind: 'other', parentToolCallId: null, locations: [],
  rawInput: JSON.stringify({ chat_id: 'g-1', to_user_ids: [HUMAN], text: 'Merged: yes, the CI is red on #4661' }) };
/** Where my message is, as the world knows it; the stage the page must show for it (spec.md §二). */
export type Mine = 'none' | 'queued' | 'sending' | 'host' | 'accepted' | 'failed' | 'taken';
/** `accepted`: the host settled it, the agent has not read it; the spec's stage is not settled for it, only that it stays. */
const OWED: Record<Exclude<Mine, 'none' | 'queued'>, readonly string[]> = { sending: ['sending'], host: ['waiting'], accepted: ['waiting', 'delivered'], failed: ['failed'], taken: ['delivered'] };

/**
 * `recordKeepsCutAnswer`: an answer cut by an insert reaches the record (Claude) or not (Codex, 12-08 juma3 SX2).
 * `recordNamesTurn`: the record's copy of the turn has the runtime's name for it (the host sent the prompt and holds its
 * receipt), so the hand-over keeps the rows' ids (timeline.ts `handOver`); else the copy is matched by what the agent
 * numbered and the hand-over is `no-receipt`.
 */
/**
 * `picture`: my message carries a picture (spec.md §一: its attachments are the same message as its words).
 * `queued`: my message opens the next turn (it waited in the queue above the composer, U, and was sent once the agent
 * stopped); else it is inserted mid-reply where the harness takes it (`inserted`, steering).
 */
export type Variant = { recordKeepsCutAnswer: boolean; recordNamesTurn: boolean; planApproval?: boolean; picture?: boolean; queued?: boolean;
  /** The record writes the answer before the messages that came in during it (Claude: the answer line, then the
   * dequeued user line; 12-08 juma3 ST2), not in the order the page saw them. */
  recordAnswerFirst?: boolean;
  /** The record writes what came in during the answer as a turn of its own after it, merged into one user line (Claude:
   * 12-08 juma3 ST2, FY; the entry layer's record side). */
  recordInsertsNextTurn?: boolean;
  /** The answer is long enough to be folded (「展开全文」): for the reader's fold across the hand-over. */
  longAnswer?: boolean;
  /** Replay only: the answer to an approval drawn as my message (the spec's look, with the message component dev has). */
  approvalReplyAsMessage?: boolean };
const PICTURE = [{ id: 'att-1', name: 'ci-red.png', mimeType: 'image/png' as const }];

export class World {
  // The runtime names its turns `<session>:<reference>`, as the timeline names the record's (`@@@turn-identity`).
  readonly parser = new AcpTranscriptParser({ sessionId: timelineOptions('claude').sessionId, newTurnReference: (() => { let n = 0; return () => `ref:${n++}`; })() });
  readonly fed = handFedSource({ harness: 'claude', providerSessionId: 'rv-exhaustive', roots: [] } as never);
  timeline!: Awaited<ReturnType<typeof createSessionTimeline>>;
  /** The host's own side, as `session-inserts.ts` and `session-journal.ts` keep it: where each message sent to the
   * session stands, and every turn the runtime ended, written as it was drawn. */
  readonly places = new InsertPlaces();
  readonly journal = handFedSource({ harness: 'gugu', providerSessionId: 'rv-exhaustive', roots: [] } as never);
  readonly journaled: RecordEntry[] = [];
  /** What the record will hold for this turn (written at H), in the order the runtime saw it. */
  readonly record: NormalizedEvent[] = [];
  /** Each group delivery's row at the host, by its number. */
  readonly deliveries = new Map<number, 'queued' | 'gone'>();
  mine: Mine = 'none';
  /** My messages waiting to be sent, in the order I queued them (U, V); empty: one message, m1. */
  readonly queue: string[] = [];
  /** The host gave a receipt for my message once (R): without one there is no 'waiting' (§二). */
  receipted = false;
  previous: PendingPrompt[] = [];
  readonly cache: PendingMessageProjectionCache = new WeakMap();
  words = 0;
  readonly sentAt = Date.parse('2026-12-08T00:00:05Z');
  /** The approval the agent waits on (P), until I answer it (Q). */
  asking = false;
  /** Every record op handed to the source so far: a page opened now reads exactly these (rule 10). */
  readonly pushed: (RecordEntry | { reset: 'source_replaced' })[] = [];
  /** How the turn ended: its record boundary at H. */
  ending: 'turn_end' | 'turn_aborted' | 'turn_failed' = 'turn_end';
  rewound = false;
  cut = false;
  clock = Date.parse('2026-12-08T00:00:00Z');

  constructor(readonly variant: Variant) {}
  async start() {
    this.timeline = await createSessionTimeline(this.fed.source, { ...timelineOptions('claude'), journal: this.journal.source });
    // The record holds the prompt from the start (its own entry below), not again at H.
    this.live(PROMPT, false);
    const named = this.variant.recordNamesTurn ? this.parser.activeTurn!.id.slice(`${timelineOptions('claude').sessionId}:`.length) : 'rec-turn-0';
    this.push([{ key: 'rec:u0', at: this.clock, turn: named, event: PROMPT } as RecordEntry]);
  }
  private push(ops: (RecordEntry | { reset: 'source_replaced' })[]) {
    this.pushed.push(...ops);
    this.fed.push(ops as never);
  }
  private live(event: NormalizedEvent, toRecord = true) {
    this.clock += 1_000;
    this.parser.pushEvent(event, this.clock);
    if (toRecord) this.record.push(event);
    this.timeline.syncActiveTurn(this.parser.activeTurn as never);
  }
  apply(letter: Letter) {
    switch (letter) {
      case 'T': return this.live({ kind: 'tool_call', toolCallId: 't1', title: 'Read ci.log', toolKind: 'read', status: 'in_progress', parentToolCallId: null, locations: [] });
      case 'K': return this.live({ kind: 'tool_call', toolCallId: 't1', title: 'Read ci.log', toolKind: 'read', status: 'completed', parentToolCallId: null, locations: [], outputText: 'exit 1' });
      case 'W': case 'w': {
        this.words += 1;
        // Once an insert cut the answer, what the agent says next is a message of its own (the records: Claude ST2 and
        // Codex SX2 write the words after a delivery as a new message); the cut one (a1) is what Codex never records.
        return this.live({ kind: 'message', role: 'assistant', messageId: this.cut ? 'a2' : 'a1', contentMode: 'append',
          text: this.variant.longAnswer ? `word${this.words}: ${'the CI run failed in the lint step and the unit step, '.repeat(6)}\n\n`.repeat(4) : `word${this.words} ` });
      }
      case 'N': return this.live({ ...SEND, status: 'in_progress' });
      case 'D': return this.live({ ...SEND, status: 'completed', outputText: 'sent (id=msg:aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaaa)' });
      case 'P': case 'Q': return this.applyApproval(letter);
      case 'X': case 'Z': {
        this.clock += 1_000;
        this.ending = letter === 'X' ? 'turn_aborted' : 'turn_failed';
        this.hold();
        this.parser.settleTurn(letter === 'X' ? { kind: 'cancelled' } : { kind: 'error' }, this.clock);
        this.timeline.syncActiveTurn(null);
        this.journalEnded();
        return;
      }
      case 'B': {
        // A rewind to before my message: the record is read again without it and what followed it.
        this.rewound = true;
        const cut = this.pushed.findIndex((op) => 'event' in op && (op.event as { messageId?: string }).messageId === 'm1');
        const kept = (cut < 0 ? this.pushed : this.pushed.slice(0, cut)).filter((op) => !('reset' in op));
        this.pushed.length = 0;
        this.push([{ reset: 'source_replaced' }, ...(kept as RecordEntry[])]);
        return;
      }
      case 'E': this.hold(); this.clock += 1_000; this.parser.endTurn(this.clock); this.timeline.syncActiveTurn(null); this.journalEnded(); return;
      case 'H': return this.handOverToRecord();
      default: return this.applyPersonInput(letter);
    }
  }
  private applyPersonInput(letter: Letter) {
    switch (letter) {
      case 'G': case 'g': this.deliveries.set(letter === 'G' ? 1 : 2, 'queued'); return;
      case 'A': case 'a': return this.takeDelivery(letter === 'A' ? 1 : 2);
      case 'U': case 'V': this.queue.push(letter === 'U' ? 'm1' : 'm2'); this.mine = 'queued'; return;
      // Queued ones are sent by the host once the agent stops (it holds them already); else the page sends it.
      case 'S': this.mine = this.queue.length ? 'host' : 'sending'; if (this.queue.length) this.receipted = true; return;
      case 'R': this.mine = 'host'; this.receipted = true; return;
      // The host takes it in at once and lists it no more (an accepted row is the agent's: dc28 12-08 IF5, the host's
      // LifeView at 0.12 s has count 0), and the runtime injects it (dc28 12-08 IF1-IF4, Claude: receipt accepted, admission
      // injected; the raw log has the `prompt` and no echo): the running turn draws it, under its host id. The record has it
      // only once the agent reads it, which this agent never does here.
      case 'I': {
        this.mine = 'accepted';
        this.receipted = true;
        return this.live({ kind: 'message', role: 'user', messageId: 'm1', text: WORDS.m1!, steering: true, _meta: { guguClientMessageId: 'm1' } as never }, false);
      }
      case 'F': this.mine = 'failed'; return;
      case 'Y': this.mine = 'host'; return;
      case 'M': return this.takeOwnMessages();
    }
  }
  private takeDelivery(n: number) {
    this.deliveries.set(n, 'gone');
    this.cut = true;
    if (!this.variant.recordKeepsCutAnswer) for (let i = this.record.length - 1; i >= 0; i -= 1) if (this.record[i]!.kind === 'message' && (this.record[i] as { role: string }).role === 'assistant') this.record.splice(i, 1);
    return this.live({ kind: 'message', role: 'user', messageId: `d${n}`, text: envelope(n), steering: true });
  }
  private takeOwnMessages() {
    this.mine = 'taken';
    // Only an insert mid-turn cuts the answer; a queued message opens the next turn after it ended.
    if (!this.variant.queued) this.cut = true;
    if (!this.variant.queued && !this.variant.recordKeepsCutAnswer) for (let i = this.record.length - 1; i >= 0; i -= 1) if (this.record[i]!.kind === 'message' && (this.record[i] as { role: string }).role === 'assistant') this.record.splice(i, 1);
    // The runtime has the picture; the record's copy does not (readers drop a user message's image blocks:
    // session-record/sources/shared.ts), which is what the hand-over then draws.
    // Queued, they open the next turn in the order they were queued (sent once the turn before it ended); inserted, it
    // steers the running one.
    // Sent after the turn ended (queued, resent), it opens the next turn: the record writes that turn on its own.
    const fresh = !this.parser.activeTurn;
    for (const [i, id] of this.mine_ids().entries()) {
      const event: NormalizedEvent = { kind: 'message', role: 'user', messageId: id, text: WORDS[id]!, ...(this.variant.queued && i === 0 ? {} : { steering: true }),
        _meta: { guguClientMessageId: id } as never, ...(this.variant.picture ? { attachments: PICTURE } : {}) };
      this.live(event, false);
      if (fresh && i === 0) this.turns.push({ at: this.record.length, name: this.turnName() });
      this.record.push({ ...event, attachments: undefined } as NormalizedEvent);
    }
  }
  private applyApproval(letter: 'P' | 'Q') {
    switch (letter) {
      case 'P': {
        this.asking = true;
        const title = this.variant.planApproval ? 'ExitPlanMode' : 'Bash';
        this.timeline.syncPendingRequests([{ itemId: 't2', kind: 'permission', title, options: [] } as never]);
        return this.live({ kind: 'tool_call', toolCallId: 't2', title, toolName: title, toolKind: 'execute', status: 'pending', parentToolCallId: null, locations: [] });
      }
      case 'Q': {
        this.asking = false;
        this.timeline.syncPendingRequests([]);
        const title = this.variant.planApproval ? 'ExitPlanMode' : 'Bash';
        this.live({ kind: 'tool_call', toolCallId: 't2', title, toolName: title, toolKind: 'execute', status: 'completed', parentToolCallId: null, locations: [], outputText: 'ok' });
        if (this.variant.approvalReplyAsMessage) this.live({ kind: 'message', role: 'user', messageId: 'q1', text: this.variant.planApproval ? '批准这个计划' : '允许', steering: true });
        return;
      }
    }
  }
  private handOverToRecord() {
    if (this.variant.recordInsertsNextTurn) {
      const steered = this.record.filter((e) => e.kind === 'message' && (e as { steering?: boolean }).steering) as Extract<NormalizedEvent, { kind: 'message' }>[];
      const own = this.record.filter((e) => !steered.includes(e as never));
      const end = (key: string) => ({ key, at: this.clock, boundary: this.ending === 'turn_end' ? { kind: 'turn_end', stopReason: 'end_turn' } : { kind: this.ending } }) as RecordEntry;
      this.push([...own.map((event, i) => ({ key: `rec:${i}`, at: this.clock, event }) as RecordEntry), end('rec:end'),
        ...(steered.length ? [{ key: 'rec:merged', at: this.clock, turn: 'rec-next', event: { kind: 'message', role: 'user', messageId: 'merged', text: steered.map((e) => e.text).join('\n') } } as RecordEntry, end('rec:end-next')] : [])]);
      return;
    }
    if (this.turns.length) {
      // Turns of their own after the first: each its entries, ended but the one still running.
      const cuts = [0, ...this.turns.map((t) => t.at), this.record.length];
      const ops: RecordEntry[] = [];
      for (let n = 0; n + 1 < cuts.length; n += 1) {
        const last = n + 2 === cuts.length;
        this.record.slice(cuts[n], cuts[n + 1]).forEach((event, i) => ops.push({ key: `rec:${n}:${i}`, at: this.clock, ...(n && !i ? { turn: this.turns[n - 1]!.name } : {}), event } as RecordEntry));
        if (!last || !this.parser.activeTurn) ops.push({ key: `rec:end:${n}`, at: this.clock, boundary: last && this.ending !== 'turn_end' ? { kind: this.ending } : { kind: 'turn_end', stopReason: 'end_turn' } } as RecordEntry);
      }
      this.push(ops);
      return;
    }
    const record = this.variant.recordAnswerFirst
      ? [...this.record.filter((e) => !(e.kind === 'message' && (e as { steering?: boolean }).steering)), ...this.record.filter((e) => e.kind === 'message' && (e as { steering?: boolean }).steering)]
      : this.record;
    this.push([...record.map((event, i) => ({ key: `rec:${i}`, at: this.clock, event }) as RecordEntry),
      { key: 'rec:end', at: this.clock, boundary: this.ending === 'turn_end' ? { kind: 'turn_end', stopReason: 'end_turn' } : { kind: this.ending } } as RecordEntry]);
  }
  /** Turns the runtime opened after the first (a message sent once the turn ended): where they start in `record`. */
  readonly turns: { at: number; name: string }[] = [];
  /** The record's name for the runtime's current turn: its own when it names it, else one of its own. */
  private turnName(): string {
    return this.variant.recordNamesTurn ? this.parser.activeTurn!.id.slice(`${timelineOptions('claude').sessionId}:`.length) : `rec-turn-${this.turns.length + 1}`;
  }
  /** My messages, in the order I queued them. */
  mine_ids(): string[] { return this.queue.length ? [...this.queue] : ['m1']; }
  /** The host's queue as it holds it now: it outlives the page (a page opened now reads it too). */
  hostView(): LifeView {
    const items = [
      ...[...this.deliveries].flatMap(([n, row]) => (row === 'queued' ? [{ seq: n, messageId: `msg:0000000${n}-0000-4000-8000-00000000000${n}`, preview: `question ${n}`, text: envelope(n),
        kind: 'inbox-batch', state: 'dispatching', failure: null, sentAt: this.sentAt + n }] : [])),
      // My message once the host has it: being handed to the agent, or failed (resendable in place).
      ...(this.mine === 'queued' || this.mine === 'host' || this.mine === 'failed' ? this.mine_ids().map((id, i) => ({ seq: 10 + i, messageId: id, preview: WORDS[id], text: WORDS[id], kind: 'ordinary',
        // Queued while the agent works: waiting to be sent, in the queue above the composer (`waits`), not in the conversation.
        state: this.mine === 'failed' ? 'failed' : this.mine === 'queued' ? 'queued' : 'dispatching',
        ...(this.mine === 'queued' ? { waits: true } : this.variant.queued ? {} : { inserted: true }),
        failure: this.mine === 'failed' ? 'send failed' : null, resendable: true, discardable: true, sentAt: this.sentAt + i })) : []),
    ];
    return { sessionId: 'rv', version: 1, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, processExited: false, nativeSession: null,
      pending: { count: items.length, items } } as unknown as LifeView;
  }
  /** What the session page's host hands the page now: the timeline's turns, the runtime's running turn, the host's rows
   * as its projection draws them, and my message while it is on its way (the sender's own copy). */
  async snapshot(): Promise<{ turns: TranscriptTurn[]; running: string | null; pending: PendingPrompt[]; sending: PendingPrompt | null }> {
    if (this.reopened) return { turns: this.reopened, running: null, pending: projectSessionPendingDeliveries([], this.hostView(), this.reopened), sending: null };
    const turns = await this.timelineTurns();
    this.previous = projectSessionPendingDeliveries(this.previous, this.hostView(), turns);
    const sending: PendingPrompt | null = this.mine === 'sending' ? { id: 'm1', text: MINE, sentAt: this.sentAt, delivery: { state: 'sending' },
      ...(this.variant.picture ? { attachments: PICTURE } : {}) } as PendingPrompt : null;
    return { turns, running: this.parser.activeTurn?.id ?? null, pending: this.previous, sending };
  }
  /** The host places each row it holds now against the turn that runs (`session-inserts.ts`). */
  private hold() { this.places.hold(lifeInserts(this.hostView()), this.parser.activeTurn as never); }
  /** The turn the runtime just ended goes to the journal as drawn (`journalCommittedTurn`), then is over for the places. */
  private journalEnded() {
    const turn = this.parser.history.at(-1)!;
    const { terminals: _terminals, ...drawn } = drawnWith(turn as never, this.places.list());
    const entry = { key: `gugu:${turn.id}@${turn.startedAt ?? 0}`, at: turn.startedAt ?? this.clock, committed: drawn, src: 0 } as RecordEntry;
    this.journaled.push(entry);
    this.journal.push([entry] as never);
    this.places.ended(turn as never);
  }
  /** The timeline's turns as its host feeds it: the inserts where they stand (live-feed.ts `syncInserts`), then the read. */
  async timelineTurns(): Promise<TranscriptTurn[]> {
    this.hold();
    this.timeline.syncInserts(this.places.list());
    return (await this.timeline.getSnapshot({ limit: 500 })).turns as unknown as TranscriptTurn[];
  }
  async page(): Promise<Seen[]> {
    // The chain ChatRoot runs on what the host hands it (`snapshot`).
    const { turns, running, pending: incoming, sending } = await this.snapshot();
    const { settled, active } = splitActiveTurn(turns, running);
    return pageOf([...settled], active, sending, incoming, this.cache, this.asking);
  }
  /** The record's turns as a page opened now reads them (no runtime). */
  private async recordTurns(): Promise<TranscriptTurn[]> {
    const fed = handFedSource({ harness: 'claude', providerSessionId: 'rv-exhaustive', roots: [] } as never, this.pushed as never);
    const journal = handFedSource({ harness: 'gugu', providerSessionId: 'rv-exhaustive', roots: [] } as never, this.journaled as never);
    const opened = await createSessionTimeline(fed.source, { ...timelineOptions('claude'), journal: journal.source });
    const turns = (await opened.getSnapshot({ limit: 500 })).turns as unknown as TranscriptTurn[];
    opened.dispose();
    return turns;
  }
  /** O in the browser: from now on the page is the one a person opens now (snapshot() hands it over). */
  reopened: TranscriptTurn[] | undefined;
  async reopen() { this.reopened = await this.recordTurns(); }
  /** Rule 10: the page a person opens now, on what the record holds (no runtime, no host). */
  async cold(): Promise<Seen[]> {
    const turns = await this.recordTurns();
    const { settled, active } = splitActiveTurn(turns, null);
    const projected = withContinuedActiveTurn(projectPendingMessages(settled, active, projectSessionPendingDeliveries([], this.hostView(), turns), new WeakMap()));
    const tail = activeTurnWithInputs(projected.active, null, projected.waiting, settled);
    return alpha([...flattenTier(projected.committed, ctx(false), segmenters), ...(tail ? flattenTier([tail], ctx(false), segmenters) : [])]);
  }
}

/** The chain ChatRoot runs on what its host hands it: the record's turns, the running one, my message on its way, the
 * host's rows. The store world (render-verify store layer) draws the session store's state through it too. */
export function pageOf(committed: TranscriptTurn[], active: TranscriptTurn | null, sending: PendingPrompt | null, incoming: readonly PendingPrompt[],
  cache: PendingMessageProjectionCache = new WeakMap(), asking = false): Seen[] {
  const projected = withContinuedActiveTurn(projectPendingMessages(committed, active, incoming, cache));
  const tail = activeTurnWithInputs(projected.active, sending, projected.waiting, committed);
  const pending = new Set(asking ? ['t2'] : []);
  return alpha([...flattenTier(projected.committed, ctx(false, pending), segmenters), ...(tail ? flattenTier([tail], ctx(true, pending), segmenters) : [])]);
}

// ── The rules (spec.md §三) ─────────────────────────────────────────────────────────────────────────────────────
export type Finding = { rule: string; detail: string };
export function judge(before: Seen[] | null, now: Seen[], insertedAt: Map<string, number>, step: number): Finding[] {
  const out: Finding[] = [];
  // §一: an element is one thing on the page, drawn once.
  for (const s of now) if (s.twice) out.push({ rule: 'R1 one element, drawn once', detail: `${s.id} drawn twice` });
  const paragraphs = [...new Set(now.flatMap((s) => (s.paragraph ? [s.paragraph] : [])))];
  const open = paragraphs.filter((p) => now.some((s) => s.paragraph === p && s.open));
  // 4. At most one open paragraph, and it is the last thing on the page.
  if (open.length > 1) out.push({ rule: 'R4 one open paragraph', detail: `open: ${open.join(', ')}` });
  if (open.length === 1) {
    const lastOfOpen = now.map((s) => s.paragraph).lastIndexOf(open[0]);
    const after = now.slice(lastOfOpen + 1);
    if (after.length) out.push({ rule: 'R4 open paragraph is last', detail: `${open[0]} is open with ${after.map((s) => s.id).join(', ')} below it` });
  }
  // 2. An insert closes the open paragraph: once a message is on the page, no paragraph above it is open, and output
  // that appears later is below it.
  for (const [id, at] of insertedAt) {
    const place = now.findIndex((s) => s.id === id);
    if (place < 0) continue;
    for (const s of now.slice(0, place)) if (s.open) { out.push({ rule: 'R2 insert closes the paragraph', detail: `${s.paragraph} still open above ${id}` }); break; }
    if (step > at) for (const s of now.slice(0, place)) if (s.paragraph && !before?.some((b) => b.id === s.id)) out.push({ rule: 'R2 later output below the insert', detail: `${s.id} (${s.paragraph}) appeared above ${id}` });
  }
  if (before) judgeFrameChanges(before, now, out);
  return out;
}

function judgeFrameChanges(before: Seen[], now: Seen[], out: Finding[]): void {
  // §二: a closed paragraph never reopens, and what it holds no longer changes (only folding may, and α reads folds open).
  for (const s of now) {
    const was = before.find((b) => b.id === s.id);
    if (!was || !was.paragraph || was.open) continue;
    if (s.open) out.push({ rule: 'closed paragraph reopens', detail: `${s.paragraph} open again` });
    // The agent's send card fills in when the send completes (#222): the one change a closed paragraph may take.
    else if (was.size !== s.size && !isSendCard(s.id)) out.push({ rule: 'closed paragraph changes', detail: `${s.id} grew ${was.size}→${s.size} after ${s.paragraph} closed` });
  }
  // A message's attachments are part of it (§一): once drawn, they stay.
  for (const s of now) {
    const was = before.find((b) => b.id === s.id);
    if (was?.attachments && (s.attachments ?? 0) < was.attachments) out.push({ rule: 'R7 attachments stay with their message', detail: `${s.id} had ${was.attachments}, now ${s.attachments ?? 0}` });
  }
  // 7. Nothing that appeared disappears (no rewind in this family).
  for (const s of before) if (!now.some((n) => n.id === s.id)) out.push({ rule: 'R7 nothing disappears', detail: `${s.id} gone` });
  // 1 / 5. Order is the order things appeared in: two things on the page both times never swap.
  const both = now.filter((n) => before.some((b) => b.id === n.id)).map((n) => n.id);
  const was = before.filter((b) => both.includes(b.id)).map((b) => b.id);
  if (both.join('|') !== was.join('|')) out.push({ rule: 'R1 order never changes', detail: `was ${was.join(' < ')}; now ${both.join(' < ')}` });
}

/** §二: my message is on the page from the moment I send it, in the stage the world says it is in. */
export function stages(now: Seen[], mine: Mine, receipted: boolean, ids: readonly string[] = ['m1']): Finding[] {
  if (mine === 'none') return [];
  // Waiting to be sent: the queue above the composer is another mechanism, outside the spec (§四); nothing there is judged.
  if (mine === 'queued') return [];
  const out: Finding[] = [];
  for (const id of ids) {
    const shown = now.find((s) => s.id === id);
    if (!shown) { out.push({ rule: 'message on the page once sent', detail: `${id} (${mine}) is not drawn` }); continue; }
    if (shown.stage === 'waiting' && !receipted) out.push({ rule: 'no waiting without a receipt', detail: `${id} drawn waiting with no host receipt` });
    else if (!OWED[mine].includes(shown.stage ?? '')) out.push({ rule: 'message stage', detail: `${id} is ${mine}: owed ${OWED[mine].join('/')}, drawn ${shown.stage}` });
  }
  return out;
}

/** The agent's own send to a group or another agent (spec 08:53 §一, yangchichi #222): a result, not an insert. Its call
 * stays in the trace and its message is drawn as a card in the paragraph, as a file an MCP tool made is; it neither closes
 * nor folds the paragraph, and when the send completes the card fills in, even in a paragraph already closed. */
export const isSendCard = (id: string) => id.endsWith(':tool:s1');
export function sends(now: Seen[], done: readonly Letter[]): Finding[] {
  if (!done.includes('N')) return [];
  const sent = now.find((s) => isSendCard(s.id));
  if (!sent) return [{ rule: 'A2A card in the paragraph', detail: done.includes('D') ? 'the sent message is not drawn' : 'nothing drawn while the send is under way' }];
  return sent.paragraph ? [] : [{ rule: 'A2A card in the paragraph', detail: `${sent.id} drawn outside the paragraph` }];
}

/** §三 3: a request for approval is a message (an insert), and so is my answer to it. */
export function approvals(now: Seen[], done: readonly Letter[]): Finding[] {
  if (!done.includes('P')) return [];
  const out: Finding[] = [];
  const request = now.find((s) => s.id.endsWith(':tool:t2'));
  if (request?.paragraph) out.push({ rule: 'R3 approval request is a message', detail: `${request.id} drawn inside ${request.paragraph}` });
  if (done.includes('Q') && !now.some((s) => s.id.includes('approval-reply'))) out.push({ rule: 'R3 approval reply is a message', detail: 'my answer is not drawn' });
  return out;
}

/**
 * §二: a paragraph closes for a reason (it ran out, an insert, a stop, an error); a stop's or an error's mark belongs to the
 * paragraph it closed, the one open when the turn stopped: drawn right after it, ❌ after one an insert closed earlier.
 */
export function closeReason(now: Seen[], closed: string | undefined): Finding[] {
  if (!closed) return [];
  const at = now.findIndex((s) => s.outcome);
  if (at < 0 || !now.some((s) => s.paragraph === closed)) return [];
  const owner = now.slice(0, at).reverse().find((s) => s.paragraph || s.stage || s.insert);
  return owner?.paragraph === closed ? [] : [{ rule: 'a stop is marked on the paragraph it closed', detail: `the stop follows ${owner?.id ?? 'nothing'}, ❌ ${closed}` }];
}

/** The rules that compare a frame with the one before it: what changes at the hand-over is rule 8's. */
export const CHANGES = /^(R1 |R7 |R2 later|closed paragraph)/;

// ── Enumeration: every interleaving of the lanes, each lane in its own order ────────────────────────────────────────
export function interleavings(lanes: Letter[][]): Letter[][] {
  const out: Letter[][] = [];
  const walk = (at: number[], path: Letter[]) => {
    if (lanes.every((lane, i) => at[i] === lane.length)) { out.push(path); return; }
    lanes.forEach((lane, i) => { if (at[i]! < lane.length) walk(at.map((x, j) => (j === i ? x + 1 : x)), [...path, lane[at[i]!]!]); });
  };
  walk(lanes.map(() => 0), []);
  return out;
}

export type Family = { name: string; lanes: Letter[][]; tail: Letter[]; legal: (path: Letter[]) => boolean; variants: Variant[] };
export const BOTH = [true, false].flatMap((recordKeepsCutAnswer) => [true, false].map((recordNamesTurn) => ({ recordKeepsCutAnswer, recordNamesTurn })));
export const FAMILIES: Family[] = [{
  name: 'insert during output',
  // The agent works and answers; a delivery arrives and is taken in while it runs; the turn ends; the record writes it.
  lanes: [['T', 'K', 'W', 'w', 'E'], ['G', 'A']],
  tail: ['H'],
  legal: (path) => path.indexOf('A') < path.indexOf('E'),
  variants: [...BOTH, ...BOTH.map((v) => ({ ...v, recordAnswerFirst: true })), ...BOTH.map((v) => ({ ...v, recordInsertsNextTurn: true }))],
}, {
  name: 'two deliveries during output (12 events)',
  lanes: [['T', 'K', 'W', 'w', 'w', 'E'], ['G', 'A'], ['g', 'a']],
  tail: ['H'],
  legal: (path) => path.indexOf('A') < path.indexOf('E') && path.indexOf('a') < path.indexOf('E'),
  variants: [...BOTH, ...BOTH.map((v) => ({ ...v, recordAnswerFirst: true })), ...BOTH.map((v) => ({ ...v, recordInsertsNextTurn: true }))],
}, {
  name: 'my message, with a receipt',
  // I send while the agent works: sending, then the host has it (waiting), then the agent takes it in (delivered).
  lanes: [['T', 'W', 'w', 'E'], ['S', 'R', 'M']],
  tail: ['H'],
  legal: (path) => path.indexOf('M') < path.indexOf('E'),
  variants: BOTH,
}, {
  name: 'my message, no receipt',
  // A session whose host gives no receipt: sending, then delivered; never waiting.
  lanes: [['T', 'W', 'w', 'E'], ['S', 'M']],
  tail: ['H'],
  legal: (path) => path.indexOf('M') < path.indexOf('E'),
  variants: BOTH,
}, {
  name: 'my message fails and is resent',
  // Only after the turn (12-08 juma3 dc28fb3f): a message the host holds fails when the engine will not start after the
  // turn, or with the turn when its process is lost; while it runs the one failure is a refused publication (another
  // mechanism, not this letter). Resent, it opens the next turn.
  lanes: [['T', 'W', 'E'], ['S', 'R']],
  tail: ['F', 'Y', 'M', 'H'],
  legal: (path) => path.indexOf('R') < path.indexOf('E'),
  variants: BOTH.map((v) => ({ ...v, queued: true })),
}, {
  name: 'group reply backfilled',
  // The agent answers a group delivery by sending to the group, then says something here; another delivery arrives.
  lanes: [['T', 'N', 'D', 'W', 'E'], ['G', 'A']],
  tail: ['H'],
  legal: (path) => path.indexOf('A') < path.indexOf('E'),
  variants: BOTH,
}, {
  name: 'my message queued while the agent works, sent when it stops',
  // The default path: it waits above the composer (outside the spec, §四) until the agent stops; judged from the moment it
  // is sent and opens the next turn.
  lanes: [['T', 'W', 'w', 'E'], ['U'], ['V']],
  tail: ['S', 'M', 'H'],
  legal: (path) => path.indexOf('U') < path.indexOf('E') && path.indexOf('V') < path.indexOf('E'),
  variants: BOTH.map((v) => ({ ...v, queued: true })),
}, {
  name: 'my message with a picture',
  lanes: [['T', 'W', 'E'], ['S', 'R', 'M']],
  tail: ['H'],
  legal: (path) => path.indexOf('M') < path.indexOf('E'),
  variants: BOTH.map((v) => ({ ...v, picture: true })),
}, {
  name: 'approval (a permission)',
  // The agent works, asks for a permission and waits; I answer; it goes on and ends.
  lanes: [['T', 'K', 'P', 'Q', 'W', 'E']],
  tail: ['H'],
  legal: () => true,
  variants: BOTH,
}, {
  name: 'approval (a plan)',
  lanes: [['T', 'K', 'P', 'Q', 'W', 'E']],
  tail: ['H'],
  legal: () => true,
  variants: BOTH.map((v) => ({ ...v, planApproval: true })),
}, {
  name: 'stop while I send',
  lanes: [['T', 'W', 'w', 'X'], ['S', 'R']],
  tail: ['H'],
  legal: (path) => path.indexOf('R') < path.indexOf('X'),
  variants: [...BOTH, ...BOTH.map((v) => ({ ...v, recordAnswerFirst: true })), ...BOTH.map((v) => ({ ...v, recordInsertsNextTurn: true }))],
}, {
  name: 'error while I send',
  lanes: [['T', 'W', 'w', 'Z'], ['S', 'R']],
  tail: ['H'],
  legal: (path) => path.indexOf('R') < path.indexOf('Z'),
  variants: BOTH,
}, {
  name: 'my message taken by the host, the turn fails before the agent reads it',
  // dc28 12-08 IF1-IF3 (Claude): inserted while a command runs, taken by the host at once, the harness dies before its next
  // step reads it; the turn ends failed. (Codex injects at once: that is S R M.)
  lanes: [['T', 'W', 'w', 'Z'], ['S', 'I']],
  tail: ['H'],
  legal: (path) => path.indexOf('I') < path.indexOf('Z'),
  variants: BOTH,
}, {
  name: 'rewind to before my message',
  lanes: [['T', 'W', 'w', 'E'], ['S', 'R', 'M']],
  tail: ['H', 'B'],
  legal: (path) => path.indexOf('M') < path.indexOf('E'),
  variants: BOTH,
}];

