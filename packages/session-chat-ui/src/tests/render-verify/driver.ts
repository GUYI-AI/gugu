/**
 * Render-verify driver: mounts the real session page (createChatView on createChatState), applies a scenario's host
 * events in order, and reads every painted frame against the rules (rules.ts). A violation records the frame, the
 * time since the scenario started, the step that preceded it and the DOM evidence; the first one of each rule also
 * gets a screenshot.
 */
import { page } from 'vitest/browser';
import { createChatContext } from '@session-chat/chat-context';
import type { ChatTranslator } from '@session-chat/localization';
import { createChatState } from '@session-chat/state/chat-state';
import { createChatView } from '@session-chat/chat-view';
import type { ChatCommands } from '@session-chat/commands';
import type { TranscriptTurn } from '@session-chat/model';
import type { PendingPrompt } from '@session-chat/state/pending-prompt';
import { batch } from 'solid-js';
import { splitActiveTurn } from '../../../../session-core/src/session-record/runtime-turn';
import { withContinuedActiveTurn } from '@session-chat/state/conversation-segments';
import { applyTranscriptSnapshot, planHistorySync } from '../../../../../apps/desktop/src/components/assistant-ui/transcript-sync';
import { projectSessionPendingDeliveries } from '../../../../../apps/desktop/src/lib/pendingSessionDeliveries';
import { projectPhonePendingInputs } from '../../../../../apps/desktop/src/components/session-watch/phone-pending-inputs';
import type { LifeView } from '../../../../../apps/desktop/src/session/shared/core/sessions/session-life';
import { untilStable } from '../../../../../tests/support/awaitCondition';
import { frameRules, onScreen, settleRules, wordsInPage, type Ledger, type Promised, type RuleId, type Violation } from './rules';

export type Mounted = {
  state: ReturnType<typeof createChatState>;
  host: HTMLElement;
};

export type Step = {
  note: string;
  apply: (m: Mounted) => void;
  /** User messages the host hands over in this step (pending prompt or a turn carrying them). Same id = same message. */
  promise?: { id: string; text: string }[];
  /** Ids the host withdraws (a send cancelled before it ran). */
  withdraw?: string[];
  /** Painted frames to read after the step before the next one; default 3. `settle` waits for layout to stop instead. */
  frames?: number;
  settle?: boolean;
  /** A reader's click on a process row: recorded so R6 keeps the reader's choice. */
  toggle?: string;
  /** Turn state for R6 after this step: `<turnId>:process` → live or done (done = the host ended the turn). */
  processes?: Record<string, 'live' | 'done'>;
  /** The truth this step hands the page (render-verify v2): record lines read so far, and the host's rows. */
  truth?: { lines: number; rows: { text: string; state: 'queued' | 'dispatching' }[] };
};

export type Scenario = {
  id: string;
  sources: string[];
  width?: number;
  /** Page height; a record replay is taller so its newest messages stay in view under long agent output. */
  height?: number;
  dark?: boolean;
  /** How many of the newest promised messages must stay on screen (older ones may be virtualised). Default all. */
  tail?: number;
  steps: Step[];
  /** The host's translator (the replay draws the page in Chinese, as the person sees it); default: the fallback table. */
  translator?: ChatTranslator;
};

export type Finding = Omit<Violation, 'focus'> & { frame: number; frames: number; ms: number; step: number; stepNote: string; screenshot?: string; focusShot?: string };

export type Report = { scenario: string; sources: string[]; frames: number; findings: Finding[]; firstByRule: Partial<Record<RuleId, Finding>> };

/**
 * The host's message body, as far as the rules read it: the words, with links and mentions shown by their label the
 * way the product's Markdown body draws them (`@[name](aid:…)` → `@name`). The shared plainMessageBody shows the
 * raw source, which a reader never sees.
 */
const labelledMessageBody: NonNullable<ChatCommands['onMessageBodyMount']> = ({ root, message }) => {
  root.textContent = (message.content ?? '').replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1');
  return () => { root.textContent = ''; };
};

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

/**
 * @@@fonts - a browser without usable fonts paints empty bubbles and the rules stop seeing what a reader sees
 * (12-05: in a font-less container a reverted #4661 came out green). Refuse to run instead.
 */
function assertFonts() {
  for (const sample of ['Looking at the numbers.', '帮我看一下这个项目的目录结构。']) {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:fixed;left:-9999px;font:14px system-ui,sans-serif;white-space:nowrap';
    probe.textContent = sample;
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    if (width < sample.length * 4) throw new Error(`render-verify: no usable font for "${sample}" (laid out at ${width}px)`);
  }
}

/** Called on every painted frame with the page and the step last applied (render-verify v2 reads α from the DOM here). */
export type FrameWatch = (host: HTMLElement, step: Step | undefined, frame: number, state: Mounted['state']) => void;

export async function runScenario(scenario: Scenario, shotDir: string, watch?: FrameWatch): Promise<Report> {
  assertFonts();
  const height = scenario.height ?? 850;
  await page.viewport(scenario.width ?? 640, height);
  const context = createChatContext({ locale: () => 'zh-CN', ...(scenario.translator ? { translator: scenario.translator } : {}) });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.className = scenario.dark ? 'emdark' : 'emlight';
  host.style.cssText = `position:fixed;left:0;top:0;width:${scenario.width ?? 640}px;height:${height}px;background:var(--chat-bg)`;
  document.body.append(host);
  // The commands the desktop passes that change what is drawn: 「继续」 on a stopped turn (acp-chat-panel.tsx).
  const view = createChatView({ context, state, parent: host, commands: { onMessageBodyMount: labelledMessageBody, onContinueTurn: () => {} } });
  const m: Mounted = { state, host };

  const promised = new Map<string, Promised>();
  const userOpen = new Map<string, boolean>();
  const processes = new Map<string, 'live' | 'done'>();
  const shownOnce = new Set<string>();
  const owedFrames = new Map<string, number>();
  const withdrawn = new Map<string, { text: string; frames: number }>();
  let order = 0;
  const ledger = (): Ledger => {
    const list = [...promised.values()].sort((a, b) => a.order - b.order);
    const tail = list.slice(-(scenario.tail ?? list.length));
    const ended = new Set([...processes].filter(([, phase]) => phase === 'done').map(([id]) => id));
    return { promised: list, mustShow: new Set(tail.map((p) => p.id)), toggled: userOpen, ended, shownOnce, owedFrames, withdrawn };
  };

  const findings: Finding[] = [];
  const firstByRule: Report['firstByRule'] = {};
  const start = performance.now();
  let frame = 0;
  let stepIndex = -1;
  const shots: Promise<void>[] = [];
  const runs = new Map<string, { last: number; finding: Finding }>();
  const record = (found: Violation[]) => {
    for (const v of found) {
      // Same rule + same detail on consecutive frames is one finding: the first frame, and how many frames it lasted.
      const runKey = `${v.rule}\u0000${v.detail}`;
      const open = runs.get(runKey);
      if (open && open.last >= frame - 1) {
        open.last = frame;
        open.finding.frames = frame - open.finding.frame + 1;
        continue;
      }
      const { focus: _focus, ...rest } = v;
      const f: Finding = { ...rest, frame, frames: 1, ms: Math.round(performance.now() - start), step: stepIndex,
        stepNote: stepIndex < 0 ? 'mount' : scenario.steps[stepIndex]?.note ?? 'end' };
      runs.set(runKey, { last: frame, finding: f });
      findings.push(f);
      if (!firstByRule[f.rule]) {
        firstByRule[f.rule] = f;
        f.screenshot = `${shotDir}/${scenario.id}-${f.rule}.png`;
        shots.push(page.screenshot({ element: host, path: f.screenshot }).then(() => undefined, () => { f.screenshot = undefined; }));
        if (v.focus?.isConnected) {
          f.focusShot = `${shotDir}/${scenario.id}-${f.rule}-focus.png`;
          shots.push(page.screenshot({ element: v.focus, path: f.focusShot }).then(() => undefined, (error) => { f.focusShot = `failed: ${String(error).slice(0, 160)}`; }));
        }
      }
    }
  };

  let sampling = true;
  let paused = false;
  const sample = () => {
    if (!sampling) return;
    if (paused) { requestAnimationFrame(sample); return; }
    frame += 1;
    for (const w of withdrawn.values()) w.frames += 1;
    const now = ledger();
    const visible = onScreen(host, now.promised);
    for (const p of now.promised) {
      if (visible.has(p.id)) shownOnce.add(p.id);
      else owedFrames.set(p.id, (owedFrames.get(p.id) ?? 0) + 1);
    }
    record(frameRules(host, now));
    watch?.(host, scenario.steps[stepIndex], frame, state);
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);

  /**
   * @@@absent - words nowhere in the page are either lost or above the rows the list keeps rendered. Scroll up to
   * look once the scenario has ended; found only after scrolling means scrolled away, and those findings go. Looking
   * mid-run moved the page: a programmatic scroll leaves the reader's follow-the-bottom (ChatRoot `recordReaderScroll`),
   * and the page then anchored and jumped on the next update (r01: 2.5k px up), a jump the reader never causes.
   */
  const checked = new Set<Finding>();
  const confirmAbsent = async () => {
    const open = findings.filter((f) => f.absent && !checked.has(f));
    if (!open.length) return;
    const scroller = [...host.querySelectorAll<HTMLElement>('*')]
      .filter((el) => el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))
      .sort((a, b) => b.clientHeight - a.clientHeight)[0];
    const found = new Set<string>();
    const returned = new Set(open.map((f) => f.absent!).filter((id) => wordsInPage(host, promised.get(id)?.text ?? '')));
    if (scroller) {
      paused = true;
      const back = scroller.scrollTop;
      // Back by distance from the bottom: rows measured while looking change the height above them.
      const fromBottom = scroller.scrollHeight - scroller.clientHeight - back;
      // Words back in place without scrolling came back after going missing: that absence was real, keep it.
      const ids = new Set(open.map((f) => f.absent!).filter((id) => !returned.has(id)));
      while (ids.size && scroller.scrollTop > 0) {
        scroller.scrollTop = Math.max(0, scroller.scrollTop - scroller.clientHeight * 0.8);
        await nextFrame(); await nextFrame();
        for (const id of ids) {
          const p = promised.get(id);
          if (p && wordsInPage(host, p.text)) { found.add(id); ids.delete(id); }
        }
      }
      scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - fromBottom;
      await nextFrame(); await nextFrame();
      paused = false;
    }
    for (const f of open) {
      checked.add(f);
      if (!found.has(f.absent!)) {
        f.evidence += returned.has(f.absent!) ? '; back in place later (the absence was real)' : '; not found scrolling up either';
        continue;
      }
      findings.splice(findings.indexOf(f), 1);
      for (const [runKey, run] of runs) if (run.finding === f) runs.delete(runKey);
      if (firstByRule[f.rule] === f) delete firstByRule[f.rule];
    }
  };

  /** What a step tells the ledger before it is applied: messages it hands over or takes back, a line the reader toggles. */
  const takeStep = (step: Step) => {
    for (const p of step.promise ?? []) if (!promised.has(p.id)) promised.set(p.id, { ...p, order: order++ });
    for (const p of step.promise ?? []) withdrawn.delete(p.id);
    for (const id of step.withdraw ?? []) {
      const gone = promised.get(id);
      if (gone) withdrawn.set(id, { text: gone.text, frames: 0 });
      promised.delete(id); shownOnce.delete(id); owedFrames.delete(id);
    }
    if (step.toggle) {
      const row = host.querySelector<HTMLElement>(`[data-conversation-process="${CSS.escape(step.toggle)}"]`);
      const open = row?.getAttribute('aria-expanded') === 'true';
      row?.click();
      userOpen.set(step.toggle, !open);
    }
  };

  try {
    for (stepIndex = 0; stepIndex < scenario.steps.length; stepIndex += 1) {
      const step = scenario.steps[stepIndex]!;
      takeStep(step);
      step.apply(m);
      for (const [id, phase] of Object.entries(step.processes ?? {})) processes.set(id, phase);
      if (step.settle) {
        await untilStable(`settle after "${step.note}"`, () => [...host.querySelectorAll<HTMLElement>('[data-row-kind]')]
          .map((row) => [row.getBoundingClientRect().top, row.getBoundingClientRect().height, row.getAttribute('aria-expanded')]), 6)
          .catch(() => undefined);
        record(settleRules(host, ledger()));
      } else {
        for (let i = 0; i < (step.frames ?? 3); i += 1) await nextFrame();
      }
    }
    for (let i = 0; i < 6; i += 1) await nextFrame();
    record(settleRules(host, ledger()));
    // Sampling ends here, so every finding goes through the absent check below.
    sampling = false;
    await confirmAbsent();
    // The settled page, for a reader or an image judge, whatever the rules said.
    await page.screenshot({ element: host, path: `${shotDir}/${scenario.id}-final.png` }).catch(() => undefined);
  } finally {
    sampling = false;
    await Promise.all(shots);
    view.dispose();
    state.dispose();
    context.dispose();
    host.remove();
  }
  return { scenario: scenario.id, sources: scenario.sources, frames: frame, findings, firstByRule };
}

/** A folded record (fold.test.ts): live snapshots as keys into one turn table, plus the record read cold at the end. */
export type Folded = {
  name: string;
  table: Record<string, TranscriptTurn>;
  steps: { lines: number; keys: string[]; expected: Expected[]; arrivals: { line: number; part: number; text: string }[] }[];
  cold: { lines: number; turns: TranscriptTurn[]; expected: Expected[] };
  error: string | null;
  /** The raw record (render-verify v2 reads its evidence from here, never from the folded turns). */
  lines?: string[];
  harness?: 'claude' | 'codex';
};
type Expected = { id: string; line: number; text: string };

/**
 * @@@host - what the session page's host does with one update (session-transcript-view.aui.tsx): split off the running
 * turn (`splitActiveTurn`), write history by the cheapest step against what it wrote last (`planHistorySync`, by
 * reference), and set the pending prompt and pending messages, all in one Solid batch.
 */
export function createHostFeed(state: Mounted['state']) {
  let written: readonly TranscriptTurn[] = [];
  return (turns: readonly TranscriptTurn[], pendingPrompt: PendingPrompt | null, pendingMessages: PendingPrompt[]) => {
    const { settled, active } = splitActiveTurn(turns, undefined);
    batch(() => {
      applyTranscriptSnapshot(state.transcript, planHistorySync(written, settled), active);
      written = settled;
      state.session.setPendingPrompt(pendingPrompt);
      state.session.setPendingMessages(pendingMessages);
    });
    return { settled, active };
  };
}

const sameText = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/**
 * @@@client-id - typed words the host sent carry their queue row's id on the record's copy (session-runtime cell.ts
 * `createSubmittedPromptMessage` `guguClientMessageId`; kept through the host's receipts, contract.ts
 * `nativeInputIdentity`), and the phone settles a queue row by that id (phone-pending-inputs.ts). A native record has
 * no such id, so each typed arrival is matched, in record order, to the next user message with its words. Turns keep
 * their reference while unchanged, as the host's do (`planHistorySync` diffs by reference).
 */
function withClientIds(folded: Folded): (turn: TranscriptTurn) => TranscriptTurn {
  const typed = folded.steps.flatMap((s) => s.arrivals).filter((a) => !a.text.includes('<gugu_delivery'));
  const owner = new Map<string, string>();
  let next = 0;
  // Every snapshot, in order: a message a rewind drops later was still sent, and still carried its id while shown.
  for (const step of folded.steps) for (const key of step.keys) for (const item of folded.table[key]!.items) {
    if (item.kind !== 'message' || item.role !== 'user' || owner.has(item.id)) continue;
    const at = typed.findIndex((a, i) => i >= next && sameText(a.text, item.text));
    if (at < 0) continue;
    owner.set(item.id, `row:${typed[at]!.line}.${typed[at]!.part}`);
    next = at + 1;
  }
  const done = new WeakMap<TranscriptTurn, TranscriptTurn>();
  return (turn) => {
    let out = done.get(turn);
    if (!out) {
      out = turn.items.some((item) => owner.has(item.id)) ? { ...turn, items: turn.items.map((item) => {
        const id = owner.get(item.id);
        return id && item.kind === 'message' ? { ...item, _meta: { ...item._meta, guguClientMessageId: id } } : item;
      }) } : turn;
      done.set(turn, out);
    }
    return out;
  };
}

/**
 * Turn state for R6: the running turn is live, and so are the ended turns it carries on (a turn the agent opened
 * because its background work finished joins the one before it, conversation-segments `withContinuedActiveTurn`, #2587).
 */
function processStates(turns: readonly TranscriptTurn[]): Record<string, 'live' | 'done'> {
  const { settled, active } = splitActiveTurn(turns, undefined);
  const { committed } = withContinuedActiveTurn({ committed: settled, active });
  const live = new Set([...settled.slice(committed.length), ...(active ? [active] : [])]);
  return Object.fromEntries(turns.map((turn) => [`${turn.id}:process`, live.has(turn) ? 'live' : 'done']));
}

/** How the host's updates reach the page while a record is written. */
export type Timing = {
  name: string;
  /** Feed every `every`-th snapshot only: updates that coalesce into one render. */
  every: number;
  /** Steps an input stays in the host's queue as dispatching after the record has it (its receipt is late). The host's
   * view never lists an accepted row (session-pending.ts `unaccepted`), so a late row is a dispatching one. */
  receiptLag: number;
};

export const TIMINGS: Timing[] = [
  { name: 'live', every: 1, receiptLag: 0 },
  { name: 'burst', every: 3, receiptLag: 0 },
  { name: 'late-receipt', every: 1, receiptLag: 2 },
];

/**
 * A folded record as host updates under one timing. Each input is in the host's queue from the step before the record
 * has it (a person's delivery as a pending message through `projectSessionPendingDeliveries`, typed words as the pending
 * prompt through `projectPhonePendingInputs`: the host's own projectors) until its receipt clears, `receiptLag` steps after the record has it. What must
 * show is counted from the raw lines (`expected`), never from the folded turns, and from the moment it is queued.
 */
export function recordScenario(folded: Folded, timing: Timing): Scenario {
  const snaps = folded.steps.filter((_, i, all) => i % timing.every === timing.every - 1 || i === all.length - 1);
  const typedIds = withClientIds(folded);
  const turnsOf = (keys: string[]) => keys.map((key) => typedIds(folded.table[key]!));
  const at = (i: number) => folded.steps.indexOf(snaps[i]!);
  let before = new Set<string>();
  let projected: PendingPrompt[] = [];
  let prompts: PendingPrompt[] = [];
  let feed: ReturnType<typeof createHostFeed> | null = null;
  const steps: Step[] = snaps.map((snap, i) => {
    const turns = turnsOf(snap.keys);
    const self = at(i);
    const next = folded.steps[self + 1];
    // Queued: the next snapshot's inputs (sent, not in the record yet) and this one's, while their receipt lags.
    // Only inputs the host had queued before (a fed snapshot ago) can still be there dispatching: the page opens on a
    // record whose earlier inputs are long gone from the queue.
    const landedFrom = Math.max(at(0) + 1, self - timing.receiptLag + 1);
    const queued = [
      ...folded.steps.slice(landedFrom, self + 1).flatMap((s) => s.arrivals.map((a) => ({ ...a, state: 'dispatching' as const }))),
      ...(next?.arrivals ?? []).map((a) => ({ ...a, state: 'queued' as const })),
    ];
    const deliveries = queued.filter((a) => a.text.includes('<gugu_delivery'));
    const typed = queued.filter((a) => !a.text.includes('<gugu_delivery'));
    const ahead = new Map((next?.expected ?? []).map((e) => [e.id, e]));
    const pendingExpected = queued.flatMap((a) => [...ahead.values()].filter((e) => e.line === a.line));
    const promise = [...snap.expected, ...pendingExpected.filter((e) => !snap.expected.some((x) => x.id === e.id))]
      .map((e) => ({ id: `line:${e.id}`, text: e.text }));
    const now = new Set(promise.map((p) => p.id));
    const withdraw = [...before].filter((id) => !now.has(id));
    before = now;
    const processes = processStates(turns);
    return {
      note: `record lines 1-${snap.lines}${queued.length ? ` (+${queued.length} queued)` : ''}`,
      promise,
      withdraw,
      processes,
      truth: { lines: snap.lines, rows: queued.map((a) => ({ text: a.text, state: a.state })) },
      settle: true,
      apply: ({ state }) => {
        if (i === 0) { feed = createHostFeed(state); projected = []; prompts = []; }
        const row = (a: (typeof queued)[number], kind: 'session-direct' | 'ordinary') => ({ seq: a.line * 100 + a.part, messageId: `row:${a.line}.${a.part}`,
          text: a.text, preview: a.text.slice(0, 80), kind, state: a.state, failure: null, sentAt: Date.parse('2026-12-05T00:00:00Z') + a.line * 100 + a.part });
        const life: LifeView = { sessionId: folded.name, version: i + 1, kind: 'ready', stage: null, hold: null, failure: null,
          lastExit: null, nativeSession: null, pending: { count: deliveries.length, items: deliveries.map((a) => row(a, 'session-direct')) } } as LifeView;
        projected = projectSessionPendingDeliveries(projected, life, turns);
        prompts = projectPhonePendingInputs(prompts, [], typed.map((a) => row(a, 'ordinary')), turns);
        const [prompt = null, ...more] = prompts;
        feed!(turns, prompt, [...projected, ...more]);
      },
    };
  });
  return { id: `${folded.name}~${timing.name}`, sources: [folded.name], tail: 2, height: 2400, steps };
}

/**
 * The record opened later in one go: the page mounts on the whole record read cold, as a reader reopening the session
 * sees it. Replayed step by step, a bubble that was once the newest stays expanded; opened cold it is folded.
 */
export function recordOpenScenario(folded: Folded): Scenario {
  const turns = folded.cold.turns;
  const processes = processStates(turns);
  return { id: `${folded.name}@open`, sources: [folded.name], tail: 2, height: 2400, steps: [{
    note: `record lines 1-${folded.cold.lines}, opened cold`,
    promise: folded.cold.expected.map((e) => ({ id: `line:${e.id}`, text: e.text })),
    processes,
    settle: true,
    apply: ({ state }) => { createHostFeed(state)(turns, null, []); },
  }] };
}
