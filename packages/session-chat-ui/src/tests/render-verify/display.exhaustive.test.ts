/**
 * Render-verify, display messages × timing (render-verify/穷举设计.md): every order of a few events, through the real
 * code, judged by the spec's rules (render-verify/建模定稿.md) after every event.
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
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
import { splitActiveTurn } from '../../../../session-core/src/session-record/runtime-turn';
import { handFedSource, timelineOptions } from '../../../../session-core/tooling/render-verify/record-ops';
import { projectSessionPendingDeliveries } from '../../../../../apps/desktop/src/lib/agents/pendingSessionDeliveries';
import type { LifeView } from '../../../../../apps/desktop/src/session/shared/core/sessions/session-life';

// ── The page's rows (flattenTier with one row per item, as folded-page.test.ts lays a conversation out) ────────────
const segmenters = new Proxy({}, { get: (_t, kind: string) => ({ kind, segment: (item: unknown) => [unit(kind, item as never, item as never, { key: 'self' })] }) }) as Record<string, ItemSegmenter>;
// Every fold revealed: a folded row is still on the page (建模定稿.md §三 5: folding is not disappearing).
const ctx = (active: boolean) => ({ actor: () => null, chatName: () => null, translate, agentConversation: true, active, expanded: () => true, revealAllFolds: true,
  isTurnProcessExpanded: () => true, pendingToolCallIds: () => new Set(), terminalSnapshot: () => null, plan: () => null, caches: {} }) as unknown as SegmentCtx;

/** One element on the page as α reads it: its id, its paragraph (agent output) or its message stage (a message). */
type Seen = { id: string; paragraph?: string; open?: boolean; stage?: string; size?: number };
function alpha(rows: readonly RenderUnit[]): Seen[] {
  const out: Seen[] = [];
  const add = (row: RenderUnit) => {
    for (const child of row.children ?? []) add(child);
    if (row.children?.length) return;
    const data = row.data as { kind?: string; role?: string; text?: string; id?: string; conversationPart?: string } & Record<string, unknown>;
    const said = data && data.role === 'user' ? saidMarker(data as never) : null;
    if (said) { if (!out.some((s) => s.id === said.id)) out.push({ id: said.id, stage: said.stage }); return; }
    // An agent message (建模定稿.md §一 ①): its words, a thinking, a tool call. The rows a paragraph draws around them
    // (its head, the process line, the reply's head) are the paragraph's chrome, not elements of their own.
    const message = data?.kind === 'message' ? data.conversationPart !== 'head' : data?.kind === 'thinking' || /tool-call$/.test(data?.kind ?? '');
    const size = typeof data?.text === 'string' ? data.text.length : undefined;
    if (message && row.rvParagraph) out.push({ id: String(data.id ?? row.itemId), paragraph: row.rvParagraph.id, open: row.rvParagraph.open, size });
  };
  for (const row of rows) add(row);
  return out;
}

// ── Events ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const HUMAN = 'user:22222222-2222-4222-8222-222222222222';
const envelope = (n: number) => `<gugu_delivery route="chat" chat="g-1" chat_kind="group" from="Ann" from_id="${HUMAN}" from_type="human" msg="msg:0000000${n}-0000-4000-8000-00000000000${n}">\n<![CDATA[question ${n}]]>\n  <arrival>reply with message_send</arrival>\n</gugu_delivery>`;
/** The person's prompt, with the client id the host stamps on what it sends (contract.ts `nativeInputIdentity`). */
const PROMPT: NormalizedEvent = { kind: 'message', role: 'user', messageId: 'u0', text: 'Please look at the CI failures', _meta: { guguClientMessageId: 'c0' } as never };

/** What I send while the agent runs (the person at this page). */
const MINE = 'and check the flaky one too';

/** A letter of the alphabet: what it does to the world. */
type Letter = 'T' | 'K' | 'W' | 'w' | 'G' | 'A' | 'E' | 'H' | 'S' | 'R' | 'M' | 'F' | 'Y';
const LETTER_NOTE: Record<Letter, string> = { T: 'a tool call starts', K: 'the tool call finishes', W: 'the first words appear', w: 'the words grow',
  G: 'a group delivery reaches the host (waiting)', A: 'the agent takes the delivery in', E: 'the turn ends', H: 'the record writes the turn (handover)',
  S: 'I send a message (on its way to the host)', R: 'the host has my message (its receipt: receiving)', M: 'the agent takes my message in',
  F: 'my message fails', Y: 'I resend it in place (the host has it again)' };
/** Where my message is, as the world knows it; the stage the page must show for it (建模定稿.md §二). */
type Mine = 'none' | 'sending' | 'host' | 'failed' | 'taken';
const OWED: Record<Exclude<Mine, 'none'>, readonly string[]> = { sending: ['sending'], host: ['waiting'], failed: ['failed'], taken: ['delivered'] };

/**
 * `recordKeepsCutAnswer`: an answer cut by an insert reaches the record (Claude) or not (Codex, 12-08 juma3 SX2).
 * `recordNamesTurn`: the record's copy of the turn has the runtime's name for it (the host sent the prompt and holds its
 * receipt), so the hand-over keeps the rows' ids (timeline.ts `handOver`); else the copy is matched by what the agent
 * numbered and the hand-over is `no-receipt`.
 */
type Variant = { recordKeepsCutAnswer: boolean; recordNamesTurn: boolean };

class World {
  // The runtime names its turns `<session>:<reference>`, as the timeline names the record's (`@@@turn-identity`).
  readonly parser = new AcpTranscriptParser({ sessionId: timelineOptions('claude').sessionId, newTurnReference: (() => { let n = 0; return () => `ref:${n++}`; })() });
  readonly fed = handFedSource({ harness: 'claude', providerSessionId: 'rv-exhaustive', roots: [] } as never);
  timeline!: Awaited<ReturnType<typeof createSessionTimeline>>;
  /** What the record will hold for this turn (written at H), in the order the runtime saw it. */
  readonly record: NormalizedEvent[] = [];
  host: 'none' | 'queued' | 'gone' = 'none';
  mine: Mine = 'none';
  /** The host gave a receipt for my message once (R): without one there is no 'waiting' (§二). */
  receipted = false;
  previous: PendingPrompt[] = [];
  readonly cache: PendingMessageProjectionCache = new WeakMap();
  words = 0;
  readonly sentAt = Date.parse('2026-12-08T00:00:05Z');
  cut = false;
  clock = Date.parse('2026-12-08T00:00:00Z');

  constructor(readonly variant: Variant) {}
  async start() {
    this.timeline = await createSessionTimeline(this.fed.source, timelineOptions('claude'));
    // The record holds the prompt from the start (its own entry below), not again at H.
    this.live(PROMPT, false);
    const named = this.variant.recordNamesTurn ? this.parser.activeTurn!.id.slice(`${timelineOptions('claude').sessionId}:`.length) : 'rec-turn-0';
    this.fed.push([{ key: 'rec:u0', at: this.clock, turn: named, event: PROMPT } as RecordEntry]);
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
        // Codex: an answer cut by an insert never reaches the record (12-08 juma3 SX2).
        return this.live({ kind: 'message', role: 'assistant', messageId: 'a1', contentMode: 'append', text: `word${this.words} ` }, !(this.cut && !this.variant.recordKeepsCutAnswer));
      }
      case 'G': this.host = 'queued'; return;
      case 'A': {
        this.host = 'gone';
        this.cut = true;
        if (!this.variant.recordKeepsCutAnswer) for (let i = this.record.length - 1; i >= 0; i -= 1) if (this.record[i]!.kind === 'message' && (this.record[i] as { role: string }).role === 'assistant') this.record.splice(i, 1);
        return this.live({ kind: 'message', role: 'user', messageId: 'd1', text: envelope(1), steering: true });
      }
      case 'S': this.mine = 'sending'; return;
      case 'R': this.mine = 'host'; this.receipted = true; return;
      case 'F': this.mine = 'failed'; return;
      case 'Y': this.mine = 'host'; return;
      case 'M': {
        this.mine = 'taken';
        this.cut = true;
        if (!this.variant.recordKeepsCutAnswer) for (let i = this.record.length - 1; i >= 0; i -= 1) if (this.record[i]!.kind === 'message' && (this.record[i] as { role: string }).role === 'assistant') this.record.splice(i, 1);
        return this.live({ kind: 'message', role: 'user', messageId: 'm1', text: MINE, steering: true, _meta: { guguClientMessageId: 'm1' } as never });
      }
      case 'E': this.clock += 1_000; this.parser.endTurn(this.clock); this.timeline.syncActiveTurn(null); return;
      case 'H': {
        this.fed.push([...this.record.map((event, i) => ({ key: `rec:${i}`, at: this.clock, event }) as RecordEntry),
          { key: 'rec:end', at: this.clock, boundary: { kind: 'turn_end', stopReason: 'end_turn' } } as RecordEntry]);
        return;
      }
    }
  }
  page(): Seen[] {
    const turns = this.timeline.getSnapshot({ limit: 500 }).turns as unknown as TranscriptTurn[];
    const items = [
      ...(this.host === 'queued' ? [{ seq: 1, messageId: 'msg:00000001-0000-4000-8000-000000000001', preview: 'question 1', text: envelope(1), kind: 'inbox-batch', state: 'dispatching', failure: null, sentAt: this.clock }] : []),
      // My message once the host has it: being handed to the agent, or failed (resendable in place).
      ...(this.mine === 'host' || this.mine === 'failed' ? [{ seq: 2, messageId: 'm1', preview: MINE, text: MINE, kind: 'ordinary', state: this.mine === 'host' ? 'dispatching' : 'failed',
        failure: this.mine === 'failed' ? 'send failed' : null, resendable: true, discardable: true, sentAt: this.sentAt }] : []),
    ];
    const view = { sessionId: 'rv', version: 1, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, processExited: false, nativeSession: null,
      pending: { count: items.length, items } } as unknown as LifeView;
    this.previous = projectSessionPendingDeliveries(this.previous, view, turns);
    const running = this.parser.activeTurn?.id ?? null;
    const { settled, active } = splitActiveTurn(turns, running);
    const projected = withContinuedActiveTurn(projectPendingMessages(settled, active, this.previous, this.cache));
    // My message while it is on its way to the host: the sender's own copy (the host's row takes over once it has it).
    const sending: PendingPrompt | null = this.mine === 'sending' ? { id: 'm1', text: MINE, sentAt: this.sentAt, delivery: { state: 'sending' } } as PendingPrompt : null;
    const tail = activeTurnWithInputs(projected.active, sending, projected.waiting, settled);
    return alpha([...flattenTier(projected.committed, ctx(false), segmenters), ...(tail ? flattenTier([tail], ctx(true), segmenters) : [])]);
  }
}

// ── The rules (建模定稿.md §三) ─────────────────────────────────────────────────────────────────────────────────────
type Finding = { rule: string; detail: string };
function judge(before: Seen[] | null, now: Seen[], insertedAt: Map<string, number>, step: number): Finding[] {
  const out: Finding[] = [];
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
  if (before) {
    // §二: a closed paragraph never reopens, and what it holds no longer changes (only folding may, and α reads folds open).
    for (const s of now) {
      const was = before.find((b) => b.id === s.id);
      if (!was || !was.paragraph || was.open) continue;
      if (s.open) out.push({ rule: 'closed paragraph reopens', detail: `${s.paragraph} open again` });
      else if (was.size !== s.size) out.push({ rule: 'closed paragraph changes', detail: `${s.id} grew ${was.size}→${s.size} after ${s.paragraph} closed` });
    }
    // 7. Nothing that appeared disappears (no rewind in this family).
    for (const s of before) if (!now.some((n) => n.id === s.id)) out.push({ rule: 'R7 nothing disappears', detail: `${s.id} gone` });
    // 1 / 5. Order is the order things appeared in: two things on the page both times never swap.
    const both = now.filter((n) => before.some((b) => b.id === n.id)).map((n) => n.id);
    const was = before.filter((b) => both.includes(b.id)).map((b) => b.id);
    if (both.join('|') !== was.join('|')) out.push({ rule: 'R1 order never changes', detail: `was ${was.join(' < ')}; now ${both.join(' < ')}` });
  }
  return out;
}

/** §二: my message is on the page from the moment I send it, in the stage the world says it is in. */
function stages(now: Seen[], mine: Mine, receipted: boolean): Finding[] {
  if (mine === 'none') return [];
  const shown = now.find((s) => s.id === 'm1');
  if (!shown) return [{ rule: 'message on the page once sent', detail: `my message (${mine}) is not drawn` }];
  if (shown.stage === 'waiting' && !receipted) return [{ rule: 'no waiting without a receipt', detail: 'drawn waiting with no host receipt' }];
  return OWED[mine].includes(shown.stage ?? '') ? [] : [{ rule: 'message stage', detail: `my message is ${mine}: owed ${OWED[mine].join('/')}, drawn ${shown.stage}` }];
}

// ── Enumeration: every interleaving of the lanes, each lane in its own order ────────────────────────────────────────
function interleavings(lanes: Letter[][]): Letter[][] {
  const out: Letter[][] = [];
  const walk = (at: number[], path: Letter[]) => {
    if (lanes.every((lane, i) => at[i] === lane.length)) { out.push(path); return; }
    lanes.forEach((lane, i) => { if (at[i]! < lane.length) walk(at.map((x, j) => (j === i ? x + 1 : x)), [...path, lane[at[i]!]!]); });
  };
  walk(lanes.map(() => 0), []);
  return out;
}

type Family = { name: string; lanes: Letter[][]; tail: Letter[]; legal: (path: Letter[]) => boolean; variants: Variant[] };
const BOTH = [true, false].flatMap((recordKeepsCutAnswer) => [true, false].map((recordNamesTurn) => ({ recordKeepsCutAnswer, recordNamesTurn })));
const FAMILIES: Family[] = [{
  name: 'insert during output',
  // The agent works and answers; a delivery arrives and is taken in while it runs; the turn ends; the record writes it.
  lanes: [['T', 'K', 'W', 'w', 'E'], ['G', 'A']],
  tail: ['H'],
  legal: (path) => path.indexOf('A') < path.indexOf('E'),
  variants: BOTH,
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
  lanes: [['T', 'W', 'E'], ['S', 'R', 'F', 'Y', 'M']],
  tail: ['H'],
  legal: (path) => path.indexOf('M') < path.indexOf('E'),
  variants: BOTH,
}];

describe('render-verify: display messages × timing, exhaustive', () => {
  for (const family of FAMILIES) {
    it(family.name, { timeout: 600_000 }, async () => {
      const paths = interleavings(family.lanes).filter(family.legal).map((p) => [...p, ...family.tail]);
      const byRule = new Map<string, { count: number; shortest: string; detail: string; variant: Variant }>();
      let steps = 0;
      const started = performance.now();
      for (const variant of family.variants) {
        for (const path of paths) {
          const world = new World(variant);
          await world.start();
          let before: Seen[] | null = world.page();
          const insertedAt = new Map<string, number>();
          for (const [step, letter] of path.entries()) {
            world.apply(letter);
            const now = world.page();
            steps += 1;
            if (process.env.RV_DEBUG && path.join(' ') === process.env.RV_DEBUG && JSON.stringify(variant) === (process.env.RV_DEBUG_VARIANT ?? JSON.stringify(variant))) {
              console.warn(`[debug] ${letter}: ${JSON.stringify(now)}`);
              if (letter === 'H' || letter === 'E') console.warn(`[debug] turns: ${JSON.stringify((world.timeline.getSnapshot({ limit: 500 }).turns as TranscriptTurn[]).map((t) => ({ id: t.id, items: t.items.map((i) => i.id) })))}`);
            }
            for (const s of now) if (s.stage && !insertedAt.has(s.id)) insertedAt.set(s.id, step);
            // What the hand-over (H) changes is rule 8's: the record may only add what the live stream did not have.
            for (const f of [...judge(before, now, insertedAt, step), ...stages(now, world.mine, world.receipted)].map((f) => (letter === 'H' ? { rule: `R8 hand-over changes what was drawn (${f.rule})`, detail: f.detail } : f))) {
              const string = path.slice(0, step + 1).join(' ');
              const seen = byRule.get(f.rule);
              if (!seen || string.length < seen.shortest.length) byRule.set(f.rule, { count: (seen?.count ?? 0) + 1, shortest: string, detail: f.detail, variant });
              else seen.count += 1;
            }
            before = now;
          }
          world.timeline.dispose();
        }
      }
      const ms = performance.now() - started;
      const report = { family: family.name, letters: LETTER_NOTE, strings: paths.length * family.variants.length, steps, msPerStep: +(ms / steps).toFixed(2),
        violations: Object.fromEntries([...byRule].map(([rule, v]) => [rule, v])) };
      mkdirSync('.report', { recursive: true });
      writeFileSync(`.report/exhaustive-${family.name.replace(/\W+/g, '-')}.json`, JSON.stringify(report, null, 2));
      console.warn(`[render-verify exhaustive] ${family.name}: ${report.strings} strings, ${steps} steps, ${report.msPerStep} ms/step`);
      for (const [rule, v] of byRule) console.warn(`  ${rule}: ${v.count}× — shortest ${v.shortest} (record ${v.variant.recordKeepsCutAnswer ? 'keeps' : 'drops'} the cut answer, ${v.variant.recordNamesTurn ? 'names' : 'does not name'} the turn): ${v.detail}`);
      expect(steps).toBeGreaterThan(0);
    });
  }
});
