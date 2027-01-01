/**
 * Render-verify, display messages × timing, browser layer: representative event strings of every exhaustive family
 * (exhaustive-world.ts) fed step by step into the real session page (driver.ts `runScenario`), judged on every painted
 * frame from the DOM's rv markers:
 *   look   — my message is drawn as its stage says (GUYI-AI/gugu-dev product-docs/behavior/agent-dm-rendering/spec.md §二): sending a ring, waiting three dots, delivered
 *            nothing, failed the failure line.
 *   R5     — a message of a closed paragraph keeps its box (content coordinates) and its size; what moved it is reported
 *            with it, so a fold (the one exception) can be told from a move.
 *   row    — my message's list row keeps its height when its stage changes (#3890).
 * The state layer judges order, inserts and hand-over over every interleaving; this one measures what only pixels show.
 * Output: .report/display-browser.json. Report-only until the unified fix.
 */
import { expect, it, vi } from 'vitest';
import { commands } from 'vitest/browser';
import { batch } from 'solid-js';
import { applyTranscriptSnapshot, planHistorySync } from '../../../../../apps/desktop/src/components/assistant-ui/transcript-sync';
import { splitActiveTurn } from '../../../../session-core/src/session-record/runtime-turn';
import type { TranscriptTurn } from '@session-chat/model';
import { zhCNMessages } from '../../../../../apps/desktop/src/session/renderer/localization/messages';
import { runScenario, type Scenario, type Step } from './driver';
import { FAMILIES, interleavings, World, type Letter, type Variant } from './exhaustive-world';

/** Strings per family: spread over its interleavings (the first, the last and evenly between). */
const PER_FAMILY = Number(import.meta.env.VITE_RV_PER_FAMILY ?? 4);
const LOOK: Record<string, string> = { sending: 'ring', waiting: 'dots', delivered: 'none', failed: 'failure line' };

type Box = { top: number; height: number };
type Drawn = { id: string; paragraph?: string; open?: boolean; stage?: string; look?: string; box: Box; row?: number };
type Finding = { scenario: string; string: string; step: number; rule: string; detail: string };
const trace: unknown[] = [];

/** α from the DOM: my messages (rv said markers) and the agent's messages of each paragraph (rows marked with it). */
function drawn(host: HTMLElement): Drawn[] {
  const scroller = [...host.querySelectorAll<HTMLElement>('*')].filter((el) => el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))
    .sort((a, b) => b.clientHeight - a.clientHeight)[0];
  const offset = scroller ? scroller.scrollTop - scroller.getBoundingClientRect().top : 0;
  const box = (el: HTMLElement): Box => { const r = el.getBoundingClientRect(); return { top: r.top + offset, height: r.height }; };
  const out: Drawn[] = [];
  for (const node of host.querySelectorAll<HTMLElement>('[data-rv-kind="said"]')) {
    if (node.parentElement?.closest(`[data-rv-id="${CSS.escape(node.dataset.rvId ?? '')}"]`)) continue;
    const look = node.querySelector('.gg-ring-march') ? 'ring' : node.querySelector('.gg-receive-dot') ? 'dots' : node.querySelector('[role="alert"][data-send-state]') ? 'failure line' : 'none';
    out.push({ id: node.dataset.rvId!, stage: node.dataset.rvStage, look, box: box(node), row: node.closest<HTMLElement>('[data-index]')?.getBoundingClientRect().height });
  }
  for (const row of host.querySelectorAll<HTMLElement>('[data-rv-paragraph][data-item-id]')) {
    out.push({ id: row.dataset.itemId!, paragraph: row.dataset.rvParagraph, open: row.dataset.rvParagraphState === 'open', box: box(row) });
  }
  return out;
}

function scenarioOf(family: (typeof FAMILIES)[number], path: Letter[], variant: Variant, world: World, findings: Finding[]): { scenario: Scenario; watch: Parameters<typeof runScenario>[2] } {
  let written: readonly TranscriptTurn[] = [];
  // The world's timeline keeps its turns in memory (no store): its snapshot is in hand before the step's frames are read.
  const feed: Step['apply'] = ({ state }) => void world.snapshot().then(({ turns, running, pending, sending }) => {
    const { settled, active } = splitActiveTurn(turns, running);
    batch(() => {
      applyTranscriptSnapshot(state.transcript, planHistorySync(written, settled), active);
      written = settled;
      state.session.setPendingPrompt(sending);
      state.session.setPendingMessages(pending);
    });
  });
  const id = `${family.name} :: ${path.join(' ')} :: ${variant.recordKeepsCutAnswer ? 'keeps' : 'drops'}/${variant.recordNamesTurn ? 'named' : 'unnamed'}`;
  const steps: Step[] = [{ note: 'start', apply: feed, frames: 6 },
    // O: the page a person opens now; the record is read again, so it is drawn a few frames later.
    ...path.map((letter): Step => (letter === 'O' ? { note: letter, apply: (m) => { void world.reopen().then(() => feed(m)); }, frames: 24 }
      : { note: letter, apply: (m) => { world.apply(letter); feed(m); }, frames: 8 }))];
  let before: Drawn[] = [];
  /** What was drawn when this step began: a fold animates over frames, so its cause is found against the step's start. */
  let atStepStart: Drawn[] = [];
  let stepAt = -1;
  const seen = new Set<string>();
  const report = (rule: string, detail: string) => {
    const key = `${rule}\u0000${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ scenario: id, string: path.slice(0, Math.max(0, stepAt)).join(' '), step: stepAt, rule, detail });
  };
  // §二 stop (spec 08:56, yangchichi #224): a stopped paragraph ends with one line, 「你已停止」, ❌ the stopped badge with
  // 「继续」 / 「丢弃」.
  const checkStoppedTurns = (host: HTMLElement) => {
    for (const row of host.querySelectorAll<HTMLElement>('[data-slot="turn-outcome"][data-outcome="cancelled"]')) {
      // Anything but the one line: the stopped badge (drawn whether or not the turn is the latest), 「继续」, 「丢弃」.
      const drawnThere = [...row.querySelectorAll<HTMLElement>('[data-slot="turn-outcome-badge"], button')].map((b) => b.textContent?.trim() || b.dataset.slot).filter(Boolean);
      if (drawnThere.length || !row.querySelector('[data-slot="turn-outcome-stopped"]')) report('stop: only the line 「你已停止」', `the stopped turn draws ${drawnThere.map((b) => `「${b}」`).join(' ') || 'no stopped line'}`);
    }
  };
  // R5: a closed paragraph's messages keep their box. What changed above it says whether a fold moved it.
  const checkClosedParagraphBox = (d: Drawn, was: Drawn, now: Drawn[]) => {
    if (!was.paragraph || was.open || d.open) return;
    if (!(Math.abs(d.box.top - was.box.top) > 1 || Math.abs(d.box.height - was.box.height) > 1)) return;
    const above = now.filter((o) => o.box.top < d.box.top).flatMap((o) => {
      const p = before.find((b) => b.id === o.id);
      return !p ? [`${o.id} appeared`] : Math.abs(p.box.height - o.box.height) > 1 ? [`${o.id} ${Math.round(p.box.height)}→${Math.round(o.box.height)}`] : [];
    });
    // Rows above it that went during this step (a fold closed them, or they are no longer drawn).
    const gone = atStepStart.filter((p) => p.box.top < was.box.top && !now.some((o) => o.id === p.id));
    for (const p of gone) above.push(`${p.id} gone (${Math.round(p.box.height)}px)`);
    // And what was above it and is now below it: a reorder, not a fold.
    for (const p of atStepStart) {
      const o = now.find((x) => x.id === p.id);
      if (o && p.box.top < was.box.top && o.box.top > d.box.top) above.push(`${p.id} moved below it`);
    }
    // §三 5's exception: a paragraph's trace folds the moment the paragraph closes (it ran out or an insert closed
    // it; yangchichi 12-08 #201). Folding at any other moment moves a closed paragraph: a violation.
    // #222: the agent's send card filling in when the send completes may move what is below it.
    if (above.length && above.every((a) => /:tool:s1/.test(a) && !/moved below|gone|appeared/.test(a))) return;
    const ownTraceFolded = gone.some((p) => p.paragraph === d.paragraph);
    const closedThisStep = atStepStart.some((p) => p.paragraph === d.paragraph && p.open);
    if (ownTraceFolded && closedThisStep) return;
    report(ownTraceFolded ? 'R5 the trace folds after its paragraph closed' : 'R5 closed paragraph keeps its place', `${d.id}: top ${Math.round(was.box.top)}→${Math.round(d.box.top)}, height ${Math.round(was.box.height)}→${Math.round(d.box.height)}; above it: ${above.join(', ') || 'nothing changed'}`);
  };
  const watch: Parameters<typeof runScenario>[2] = (host, step) => {
    if (!step) return;
    const first = steps.indexOf(step) !== stepAt;
    stepAt = steps.indexOf(step);
    const now = drawn(host);
    if (first) atStepStart = before;
    if (import.meta.env.VITE_RV_TRACE && first) trace.push({ scenario: id, step: stepAt, letter: step.note, drawn: now.map((d) => `${d.id}${d.stage ? `:${d.stage}/${d.look}` : ''}${d.paragraph ? `@${d.open ? 'open' : 'closed'}` : ''}`),
      rows: [...host.querySelectorAll<HTMLElement>('[data-row-kind]')].map((r) => `${r.dataset.rowKind}${r.dataset.rvParagraph ? '¶' : ''}`).join(' ') });
    if (path.slice(0, Math.max(0, stepAt)).includes('X')) checkStoppedTurns(host);
    for (const d of now) {
      // look: the stage is drawn as the spec draws it.
      if (d.stage && d.look !== LOOK[d.stage]) report('look', `${d.id} is ${d.stage}: owed ${LOOK[d.stage]}, drawn ${d.look}`);
      const was = before.find((b) => b.id === d.id);
      if (!was) continue;
      // #3890: my message's row keeps its height when its stage changes (unless the failure line comes or goes).
      if (d.stage && was.stage && d.stage !== was.stage && d.row !== undefined && was.row !== undefined && Math.abs(d.row - was.row) > 1
        && d.stage !== 'failed' && was.stage !== 'failed') report('row height on a stage change', `${d.id} ${was.stage}→${d.stage}: row ${Math.round(was.row)}→${Math.round(d.row)}`);
      checkClosedParagraphBox(d, was, now);
    }
    before = now;
  };
  return { scenario: { id, sources: [family.name], tail: 4, height: 1200, steps }, watch };
}

/**
 * Replay capture (VITE_RV_REPLAY=<cases json>): each case's string played in the real page, and after every step the page
 * as it was painted — its DOM and where it was scrolled — with the page's CSS once. scripts render-verify/replay.mjs
 * builds the side-by-side replay (dev as drawn, the spec's owed result) from it. Nothing here is redrawn by hand.
 */
/** A case: its string in one family and record shape; `expect` gives, for a step whose spec result dev does not draw,
 * the string and record shape whose page dev draws as the spec owes it (the builder shows that page beside dev's). */
type Shape = { family: string; variant: number | Variant; string: string; openTraces?: boolean };
type ReplayCase = Shape & { name: string; expect?: Record<string, Partial<Shape>> };
/** The desktop's Chinese strings: the replay shows the page as the person sees it. */
const zh = (key: string, values: Record<string, string | number> = {}) => {
  const template = (zhCNMessages as Record<string, string>)[key];
  if (!template) throw new Error(`replay: no zh-CN string for ${key}`);
  return template.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_m, name: string) => String(values[name] ?? ''));
};
type Painted = { letter: string; html: string; scroll: number; findings: Finding[] };

/** Plays one string in the real page and keeps the page as painted at the end of every step. */
async function capture({ family: familyName, variant: chosen, string, openTraces }: Shape): Promise<Painted[]> {
  const family = FAMILIES.find((f) => f.name === familyName);
  if (!family) throw new Error(`replay: no family ${familyName}`);
  const variant = typeof chosen === 'number' ? family.variants[chosen] : chosen;
  if (!variant) throw new Error(`replay: ${familyName} has no variant ${String(chosen)}`);
  const world = new World(variant);
  await world.start();
  const findings: Finding[] = [];
  const path = string.split(' ').filter(Boolean) as Letter[];
  const { scenario, watch } = scenarioOf(family, path, variant, world, findings);
  scenario.translator = zh;
  // The page reads the clock for a running turn's time: it is the event string's clock, a second an event.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(world.clock + 800);
  for (const step of scenario.steps) {
    const apply = step.apply;
    step.apply = (m) => { apply(m); vi.setSystemTime(world.clock + 800); };
  }
  const opened = new Set<string>();
  const steps: Painted[] = [];
  let last: Omit<Painted, 'findings'> | undefined;
  let at = -1;
  const close = () => { if (last) steps.push({ ...last, findings: findings.filter((f) => f.step === at) }); };
  await runScenario(scenario, '.report/shots-replay', (host, step, frame, state) => {
    watch?.(host, step, frame, state);
    // The trace drawn open, as a reader who opened it sees it (what it holds is the point of the case).
    if (openTraces) for (const row of host.querySelectorAll<HTMLElement>('[data-conversation-process][aria-expanded="false"], [data-slot="collapse-header"][aria-expanded="false"]')) {
      const id = row.dataset.conversationProcess ?? row.dataset.collapseId ?? '';
      if (!opened.has(id)) { opened.add(id); row.click(); }
    }
    const index = step ? scenario.steps.indexOf(step) : -1;
    if (index !== at) close();
    at = index;
    const scroller = [...host.querySelectorAll<HTMLElement>('*')].find((el) => el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY));
    last = { letter: step?.note ?? 'mount', html: host.outerHTML, scroll: scroller?.scrollTop ?? 0 };
  });
  close();
  vi.useRealTimers();
  world.timeline.dispose();
  return steps;
}

/** Fonts and pictures the page loads by URL, inlined so the replay is one file that opens anywhere. */
async function inline(text: string, urls: RegExp): Promise<string> {
  const found = [...new Set([...text.matchAll(urls)].map((m) => m[1]!).filter((u) => !u.startsWith('data:')))];
  let out = text;
  for (const url of found) {
    const blob = await fetch(url).then((r) => (r.ok ? r.blob() : null), () => null);
    if (!blob) continue;
    const data = await new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsDataURL(blob); });
    out = out.split(url).join(data);
  }
  return out;
}

/**
 * Replay capture (VITE_RV_REPLAY=<cases json>): each case's string played in the real page, and after every step the page
 * as it was painted (its DOM, where it was scrolled, what the browser rules found), with the page's CSS once. The
 * builder (replay-build.mjs) lays dev's page beside the spec's. Nothing here is drawn by hand.
 */
it.runIf(import.meta.env.VITE_RV_REPLAY)('replay capture: each case\'s string, the page after every step', { timeout: 1_800_000 }, async () => {
  const cases = JSON.parse(await commands.readFile(import.meta.env.VITE_RV_REPLAY as string)) as ReplayCase[];
  const code = await (commands as unknown as { rvProvenance: () => Promise<{ line: string }> }).rvProvenance();
  const out: unknown[] = [];
  for (const c of cases) {
    const dev = await capture(c);
    const expected: Record<string, Painted> = {};
    for (const [step, e] of Object.entries(c.expect ?? {})) {
      const painted = await capture({ ...c, ...e });
      expected[step] = painted.at(-1)!;
    }
    out.push({ ...c, steps: dev, expected });
  }
  const css = await inline([...document.styleSheets].flatMap((sheet) => { try { return [...sheet.cssRules].map((r) => r.cssText); } catch { return []; } }).join('\n'), /url\(["']?([^"')]+)["']?\)/g);
  for (const c of out as { steps: Painted[]; expected: Record<string, Painted> }[]) {
    for (const p of [...c.steps, ...Object.values(c.expected)]) p.html = await inline(p.html, /src="([^"]+)"/g);
  }
  const result = JSON.stringify({ code: code.line, css, cases: out });
  await commands.writeFile('.report/replay-capture.json', result);
  console.warn(`${code.line}\n[render-verify replay] ${out.length} cases captured (.report/replay-capture.json)`);
  expect(out.length).toBe(cases.length);
});

/**
 * R8, the reader's state: an answer the reader opened (「展开全文」) stays open when the record takes the turn over. The
 * state layer reads every fold open, so only the page can tell; the long answer is opened just before H.
 */
it.skipIf(import.meta.env.VITE_RV_REPLAY)('R8: what the reader opened stays open across the hand-over', { timeout: 600_000 }, async () => {
  const code = await (commands as unknown as { rvProvenance: () => Promise<{ line: string }> }).rvProvenance();
  const family = FAMILIES.find((f) => f.name === 'insert during output')!;
  const findings: { string: string; shape: string; detail: string }[] = [];
  let opened = 0;
  for (const shape of [{}, { recordAnswerFirst: true }, { recordInsertsNextTurn: true }]) {
    for (const string of ['T W w E H', 'T K W w G A E H', 'T K W w G A W E H']) {
      const variant: Variant = { recordKeepsCutAnswer: true, recordNamesTurn: true, longAnswer: true, ...shape };
      const world = new World(variant);
      await world.start();
      const path = string.split(' ') as Letter[];
      const { scenario, watch } = scenarioOf(family, path, variant, world, []);
      const open = new Set<string>();
      let after = false;
      const at = scenario.steps.findIndex((s) => s.note === 'H');
      scenario.steps.splice(at, 0, { note: 'open', frames: 8, apply: (m) => {
        console.log('OPEN', [...m.host.querySelectorAll<HTMLElement>('[data-row-kind]')].map(r => r.dataset.rowKind + ':' + r.dataset.itemId + ':' + Math.round(r.getBoundingClientRect().height) + (r.querySelector('[data-expand-user-card]') ? ':BTN' : '')).join(' | '));
        for (const b of m.host.querySelectorAll<HTMLElement>('[data-expand-user-card]')) { open.add(b.dataset.expandUserCard!); b.click(); }
        // A long answer the reader was on when a line arrived under it is still open without a click: it counts too.
        for (const card of m.host.querySelectorAll<HTMLElement>('[data-user-card]')) if (card.getBoundingClientRect().height > 600) open.add(card.dataset.userCard!);
      } });
      await runScenario(scenario, '.report/shots-fold', (host, step, frame, state) => {
        watch?.(host, step, frame, state);
        if (step?.note === 'H') after = true;
        if (!after) return;
        for (const id of open) if (host.querySelector(`[data-expand-user-card="${CSS.escape(id)}"]`)) {
          const detail = `${id} opened by the reader before H, folded again after it`;
          if (!findings.some((f) => f.string === string && f.shape === JSON.stringify(shape) && f.detail === detail)) findings.push({ string, shape: JSON.stringify(shape), detail });
        }
      });
      opened += open.size;
      world.timeline.dispose();
    }
  }
  await commands.writeFile('.report/fold-keep.json', JSON.stringify({ code: code.line, opened, findings }, null, 2));
  console.warn(`${code.line}\n[render-verify fold] ${opened} answers opened before H; ${findings.length} folded again after it`);
  for (const f of findings) console.warn(`  R8 the hand-over keeps what the reader opened [${f.shape}] ${f.string}: ${f.detail}`);
  // Nothing opened means nothing was judged: fail loudly rather than pass.
  expect(opened).toBeGreaterThan(0);
});

it.skipIf(import.meta.env.VITE_RV_REPLAY)('display messages × timing: representative strings of every family, every painted frame', { timeout: 2_700_000 }, async () => {
  const code = await (commands as unknown as { rvProvenance: () => Promise<{ line: string }> }).rvProvenance();
  console.warn(code.line);
  const findings: Finding[] = [];
  let scenarios = 0;
  for (const family of FAMILIES) {
    const paths = interleavings(family.lanes).filter(family.legal).map((p) => [...p, ...family.tail]);
    const picks = [...new Set(Array.from({ length: Math.min(PER_FAMILY, paths.length) }, (_, i) => Math.round((i * (paths.length - 1)) / Math.max(1, PER_FAMILY - 1))))];
    const only = import.meta.env.VITE_RV_STRING as string | undefined;
    for (const index of only ? paths.flatMap((p, i) => (p.join(' ') === only ? [i] : [])) : picks) {
      // The first variant (the record keeps a cut answer and names the turn): the browser measures pixels, not hand-overs.
      const variant = family.variants[0]!;
      const world = new World(variant);
      await world.start();
      const { scenario, watch } = scenarioOf(family, paths[index]!, variant, world, findings);
      await runScenario(scenario, '.report/shots-display', watch);
      world.timeline.dispose();
      scenarios += 1;
    }
  }
  const byRule = new Map<string, Finding[]>();
  for (const f of findings) byRule.set(f.rule, [...(byRule.get(f.rule) ?? []), f]);
  await commands.writeFile('.report/display-browser.json', JSON.stringify({ code: code.line, at: new Date().toISOString(), scenarios, findings, trace }, null, 2));
  console.warn(`${code.line}\n[render-verify display browser] ${scenarios} scenarios, ${findings.length} findings (.report/display-browser.json)`);
  for (const [rule, list] of byRule) console.warn(`  ${rule}: ${list.length}× — e.g. ${list[0]!.scenario} @ step ${list[0]!.step}: ${list[0]!.detail}`);
  expect(scenarios).toBeGreaterThan(0);
});
