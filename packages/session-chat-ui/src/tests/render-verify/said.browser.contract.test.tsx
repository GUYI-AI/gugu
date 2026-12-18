/**
 * Render-verify v2, browser layer: the `said` element read from the painted page (α from the DOM's `data-rv-*`) while
 * the existing driver replays folded records through the real session page (driver.ts `recordScenario`, every timing),
 * and its hand-cut scenarios (no record: their truth is what the host handed over, the driver's ledger).
 *
 * Every painted frame, judged against the truth the last step handed over (record lines read so far, the host's rows):
 *   layer 1 — each state has its evidence (permission); one element per id; a state change is a recorded edge.
 *   layer 2 — said elements never overlap; when an element changes state it keeps, once settled, its place and height,
 *             and its list row keeps its height (unless the failure line comes or goes).
 *   layer 3 — the two collection points agree: what the DOM shows is what the row list says (state per source id).
 * A finding against evidence counts once it outlasts LATE_FRAMES painted frames (the page may draw a step a few frames
 * late); one drawn twice, an overlap or an illegal move counts on its first frame.
 * Output: .report/said-browser.json; fails on any finding outside REPORTED unless VITE_RV_REPORT_ONLY is set.
 */
import { expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { activeTurnWithInputs, withHeldDeliveries, withPageRows } from '@session-chat/state/pending-prompt';
import { withContinuedActiveTurn } from '@session-chat/state/conversation-segments';
import { LATE_FRAMES } from './rules';
import { recordScenario, runScenario, TIMINGS, type Folded, type FrameWatch, type Scenario, type Step } from './driver';
import { handScenarios } from './scenarios';
import { alphaFromDom, alphaFromTurns, type Element } from './model/alpha';
import { claudeEvidence } from './model/evidence';
import { EDGES, REWIND, judge, moves, shows, type HostRow, type Truth } from './model/said-model';

const folded = import.meta.glob('./.folded/*.json', { eager: true, import: 'default' }) as unknown as Record<string, Folded>;
const reportOnly = !!import.meta.env.VITE_RV_REPORT_ONLY;
/** Rules whose findings wait on a reproduction in the product (see the PR body): reported, not failed. */
const REPORTED = new Set(((import.meta.env.VITE_RV_REPORT as string | undefined) ?? 'edge-geometry').split(',').filter(Boolean));

/** The host's rows a step holds, by the source id of each person's delivery in them. */
function hostRows(rows: { text: string; state: 'queued' | 'dispatching' }[]): Map<string, HostRow> {
  const out = new Map<string, HostRow>();
  for (const row of rows) {
    for (const envelope of row.text.match(/<gugu_delivery\b[^>]*>/g) ?? []) {
      const id = /\bmsg="msg:([^"]+)"/.exec(envelope)?.[1];
      if (id && /from_type="human"/.test(envelope)) out.set(id, row.state);
    }
  }
  return out;
}

const split = (list: readonly Element[]) => new Map(list.flatMap((e) => e.id.split(',').map((id) => [id, e] as const)));

/** Rules judged against evidence the page may draw a few frames after the step. */
const LAGGING = new Set(['permission', 'obligation', 'collection-points']);

/** VITE_RV_TRACE: every state change with its place before and once settled (debugging the scaffold). */
const trace: unknown[] = [];

type Finding = { scenario: string; layer: 1 | 2 | 3; rule: string; detail: string; frame: number; frames: number };
type FrameFinding = Omit<Finding, 'scenario' | 'frame' | 'frames'>;

/** What the host has handed over by a step of a hand-cut scenario (the driver's ledger: promise minus withdraw). */
function handedOver(scenario: Scenario, step: Step): Map<string, HostRow> {
  const held = new Map<string, HostRow>();
  for (const s of scenario.steps.slice(0, scenario.steps.indexOf(step) + 1)) {
    for (const p of s.promise ?? []) held.set(p.id, 'queued');
    for (const id of s.withdraw ?? []) held.delete(id);
  }
  return held;
}

/**
 * `lines`: the raw record, for the evidence. A hand-cut scenario has none: its truth is what the host handed over
 * (the driver's ledger), judged on one element per id and the obligation to draw what the host holds.
 */
function watcher(scenario: Scenario, lines: string[] | null) {
  const findings: Finding[] = [];
  const open = new Map<string, Finding>();
  let before: Element[] = [];
  let beforeTop = new Map<string, { top: number; height: number; row?: number }>();
  /** Elements that changed state, with their place before: judged once the page has settled (rows animate height). */
  const settling = new Map<string, { prior: { top: number; height: number; row?: number }; move: string; at: number }>();
  const checkEvidence = (now: Element[], truth: Truth, seen: FrameFinding[]) => {
    // Layer 1, minus the obligation: a virtualised list draws only its tail (the state layer owes every fact).
    const judged = lines ? (rule: string) => rule !== 'obligation' : (rule: string) => rule === 'one-per-id' || rule === 'obligation';
    for (const v of judge(now, truth)) if (judged(v.rule)) seen.push({ layer: 1, rule: v.rule, detail: v.detail });
    for (const e of now) if ((e.drawn ?? 1) > 1) seen.push({ layer: 1, rule: 'one-per-id', detail: `${e.id} drawn ${e.drawn} times` });
    // Elements scroll in and out of the rendered window: only moves between two drawn states are judged.
    for (const { id, move, was } of moves(before, now)) {
      if (move.includes('absent') || EDGES.has(move) && !(REWIND.has(move) && !(was && truth.record.some((f) => f.rewound && shows(was, f))))) continue;
      seen.push({ layer: 1, rule: 'edge', detail: `${id} moved ${move}` });
    }
  };
  const checkOverlaps = (drawn: Element[], seen: FrameFinding[]) => {
    for (let i = 0; i < drawn.length; i += 1) for (let j = i + 1; j < drawn.length; j += 1) {
      const a = drawn[i]!.box!, b = drawn[j]!.box!;
      if (Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > 1 && Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 1) {
        seen.push({ layer: 2, rule: 'overlap', detail: `${drawn[i]!.id} and ${drawn[j]!.id}` });
      }
    }
  };
  const checkGeometry = (host: HTMLElement, now: Element[], frame: number, seen: FrameFinding[]) => {
    // Layer 2: no two said boxes overlap; a state change keeps the element's place in the content and its height.
    const scroller = [...host.querySelectorAll<HTMLElement>('*')].filter((el) => el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))
      .sort((a, b) => b.clientHeight - a.clientHeight)[0];
    const offset = scroller ? scroller.scrollTop - scroller.getBoundingClientRect().top : 0;
    const drawn = now.filter((e) => e.box && e.box.height > 0);
    checkOverlaps(drawn, seen);
    // An element's place is its own box (the marked node holds its status line); in content coordinates, so scrolling
    // is not a move. (Measuring its row instead mixed two measures: a row of one card is taller than the card.)
    const tops = new Map(drawn.map((e) => [e.id, { top: e.box!.top + offset, height: e.box!.height, row: e.rowHeight }]));
    const was = new Map(before.map((e) => [e.id, e.state]));
    for (const e of drawn) {
      const prior = beforeTop.get(e.id);
      if (prior && was.has(e.id) && was.get(e.id) !== e.state && !settling.has(e.id)) settling.set(e.id, { prior, move: `${was.get(e.id)}→${e.state}`, at: frame });
    }
    for (const [id, change] of settling) {
      const at = tops.get(id);
      if (!at) { settling.delete(id); continue; }
      if (frame - change.at < LATE_FRAMES) continue;
      settling.delete(id);
      if (import.meta.env.VITE_RV_TRACE) trace.push({ scenario: scenario.id, id, move: change.move, prior: change.prior, settled: at, frame });
      if (Math.abs(at.top - change.prior.top) > 1 || Math.abs(at.height - change.prior.height) > 1) {
        seen.push({ layer: 2, rule: 'edge-geometry', detail: `${id} ${change.move} moved ${Math.round(at.top - change.prior.top)}px, height ${Math.round(change.prior.height)}→${Math.round(at.height)}` });
      }
      // Its row keeps its height too (what follows does not move), unless the move draws or drops the failure line.
      const failing = /failed|unknown/.test(change.move);
      if (!failing && at.row !== undefined && change.prior.row !== undefined && Math.abs(at.row - change.prior.row) > 1) {
        seen.push({ layer: 2, rule: 'edge-row', detail: `${id} ${change.move} row height ${Math.round(change.prior.row)}→${Math.round(at.row)}` });
      }
    }
    return tops;
  };
  const watch: FrameWatch = (host, step, frame, state) => {
    if (!step) return;
    const truth: Truth = lines && step.truth ? { record: claudeEvidence(lines.slice(0, step.truth.lines)), host: hostRows(step.truth.rows) }
      : { record: [], host: lines ? new Map() : handedOver(scenario, step) };
    const now = alphaFromDom(host);
    const seen: FrameFinding[] = [];
    checkEvidence(now, truth, seen);
    const tops = checkGeometry(host, now, frame, seen);
    // Layer 3: the DOM and the row list agree on each drawn source id's state.
    const s = state.transcript.state;
    const projected = withContinuedActiveTurn(withPageRows(withHeldDeliveries(s.committedTurns, s.activeTurnSnapshot), state.session.state.pendingMessages));
    const tail = activeTurnWithInputs(projected.active, state.session.state.pendingPrompt, projected.waiting, s.committedTurns);
    const rows = split(alphaFromTurns([...projected.committed, ...(tail ? [tail] : [])]));
    for (const [id, e] of split(now)) {
      const row = rows.get(id);
      if (!row || row.state !== e.state) seen.push({ layer: 3, rule: 'collection-points', detail: `${id}: DOM ${e.state}, rows ${row?.state ?? 'absent'}` });
    }
    // Run lengths. What waits on evidence (the page may draw a step a few frames late) counts once it outlasts LATE_FRAMES
    // frames; a message drawn twice, an overlap or an illegal move is never legal, not for one frame.
    const keys = new Set(seen.map((f) => `${f.rule}\u0000${f.detail}`));
    for (const key of open.keys()) if (!keys.has(key)) open.delete(key);
    for (const f of seen) {
      const key = `${f.rule}\u0000${f.detail}`;
      const run = open.get(key) ?? { scenario: scenario.id, ...f, frame, frames: 0 };
      run.frames += 1;
      open.set(key, run);
      if (run.frames === (LAGGING.has(f.rule) ? LATE_FRAMES + 1 : 1)) findings.push(run);
    }
    before = now;
    beforeTop = tops;
  };
  return { watch, findings };
}

const only = (import.meta.env.VITE_RENDER_VERIFY_ONLY as string | undefined)?.split(',').filter(Boolean);
const records = Object.values(folded).filter((f) => (!only || only.some((o) => f.name.includes(o))) && f.harness === 'claude' && f.lines && f.steps.length > 0
  && claudeEvidence(f.lines).length > 0);

it('said: every painted frame of every record and timing against the model', { timeout: 2_700_000 }, async () => {
  const all: Finding[] = [];
  for (const record of records) {
    for (const timing of TIMINGS) {
      const scenario = recordScenario(record, timing);
      const w = watcher(scenario, record.lines!);
      await runScenario(scenario, '.report/shots-said', w.watch);
      all.push(...w.findings);
    }
  }
  // The hand-cut scenarios (one per reported defect): no record, so judged on what needs none.
  const hand = handScenarios.filter((s) => !only || only.some((o) => s.id.includes(o)));
  expect(records.length + hand.length, 'nothing to replay').toBeGreaterThan(0);
  for (const scenario of hand) {
    const w = watcher(scenario, null);
    await runScenario(scenario, '.report/shots-said', w.watch);
    all.push(...w.findings);
  }
  await commands.writeFile('.report/said-browser.json', JSON.stringify({ at: new Date().toISOString(), records: records.map((r) => r.name), findings: all, trace }, null, 2));
  for (const f of all.filter((f) => REPORTED.has(f.rule))) console.warn(`[render-verify report] ${f.rule} @ ${f.scenario}: ${f.detail}`);
  const failing = all.filter((f) => !REPORTED.has(f.rule));
  if (!reportOnly) expect(failing, JSON.stringify(failing.slice(0, 5), null, 2)).toEqual([]);
});
