/**
 * Render-verify driver: mounts the real session page (createChatView on createChatState), applies a scenario's host
 * events in order, and reads every painted frame against the rules (rules.ts). A violation records the frame, the
 * time since the scenario started, the step that preceded it and the DOM evidence; the first one of each rule also
 * gets a screenshot.
 */
import { page } from 'vitest/browser';
import { createChatContext } from '@session-chat/chat-context';
import { createChatState } from '@session-chat/state/chat-state';
import { createChatView } from '@session-chat/chat-view';
import type { TranscriptTurn } from '@session-chat/model';
import { isQuestionOrPlanToolName } from '@gugu/session-core/session-record/question-tools';
import { untilStable } from '../../../../../tests/support/awaitCondition';
import { plainMessageBody } from '../fixtures/plain-message-body';
import { frameRules, onScreen, settleRules, type Ledger, type Promised, type RuleId, type Violation } from './rules';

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
  /** Turn state for R6 after this step: process id → live or done. */
  processes?: Record<string, 'live' | 'done'>;
};

export type Scenario = {
  id: string;
  sources: string[];
  width?: number;
  dark?: boolean;
  /** How many of the newest promised messages must stay on screen (older ones may be virtualised). Default all. */
  tail?: number;
  steps: Step[];
};

export type Finding = Violation & { frame: number; frames: number; ms: number; step: number; stepNote: string; screenshot?: string };

export type Report = { scenario: string; sources: string[]; frames: number; findings: Finding[]; firstByRule: Partial<Record<RuleId, Finding>> };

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

export async function runScenario(scenario: Scenario, shotDir: string): Promise<Report> {
  assertFonts();
  await page.viewport(scenario.width ?? 640, 850);
  const context = createChatContext({ locale: () => 'zh-CN' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.className = scenario.dark ? 'emdark' : 'emlight';
  host.style.cssText = `position:fixed;left:0;top:0;width:${scenario.width ?? 640}px;height:850px;background:var(--chat-bg)`;
  document.body.append(host);
  const view = createChatView({ context, state, parent: host, commands: { onMessageBodyMount: plainMessageBody } });
  const m: Mounted = { state, host };

  const promised = new Map<string, Promised>();
  const userOpen = new Map<string, boolean>();
  const processes = new Map<string, 'live' | 'done'>();
  const shownOnce = new Set<string>();
  const owedFrames = new Map<string, number>();
  let order = 0;
  const ledger = (): Ledger => {
    const list = [...promised.values()].sort((a, b) => a.order - b.order);
    const tail = list.slice(-(scenario.tail ?? list.length));
    const fold = new Map<string, 'open' | 'closed' | 'live'>();
    for (const [id, phase] of processes) {
      const own = userOpen.get(id);
      fold.set(id, own !== undefined ? (own ? 'open' : 'closed') : phase === 'live' ? 'live' : 'closed');
    }
    return { promised: list, mustShow: new Set(tail.map((p) => p.id)), fold, shownOnce, owedFrames };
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
      const f: Finding = { ...v, frame, frames: 1, ms: Math.round(performance.now() - start), step: stepIndex,
        stepNote: stepIndex < 0 ? 'mount' : scenario.steps[stepIndex]?.note ?? 'end' };
      runs.set(runKey, { last: frame, finding: f });
      findings.push(f);
      if (!firstByRule[f.rule]) {
        firstByRule[f.rule] = f;
        f.screenshot = `${shotDir}/${scenario.id}-${f.rule}.png`;
        shots.push(page.screenshot({ element: host, path: f.screenshot }).then(() => undefined, () => { f.screenshot = undefined; }));
      }
    }
  };

  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    frame += 1;
    const now = ledger();
    const visible = onScreen(host, now.promised);
    for (const p of now.promised) {
      if (visible.has(p.id)) shownOnce.add(p.id);
      else owedFrames.set(p.id, (owedFrames.get(p.id) ?? 0) + 1);
    }
    record(frameRules(host, now));
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);

  try {
    for (stepIndex = 0; stepIndex < scenario.steps.length; stepIndex += 1) {
      const step = scenario.steps[stepIndex]!;
      for (const p of step.promise ?? []) if (!promised.has(p.id)) promised.set(p.id, { ...p, order: order++ });
      for (const id of step.withdraw ?? []) { promised.delete(id); shownOnce.delete(id); owedFrames.delete(id); }
      if (step.toggle) {
        const row = host.querySelector<HTMLElement>(`[data-conversation-process="${CSS.escape(step.toggle)}"]`);
        const open = row?.getAttribute('aria-expanded') === 'true';
        row?.click();
        userOpen.set(step.toggle, !open);
      }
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

/**
 * A folded record (fold.test.ts) as host steps: each prefix snapshot seeds the finished turns and sets the open one.
 * What must show is what the person typed, counted from the raw lines (`expected`), never from the folded turns.
 */
export function recordScenario(folded: { name: string; steps: { lines: number; turns: TranscriptTurn[]; expected: { line: number; text: string }[] }[] }): Scenario {
  let before = new Set<string>();
  const steps: Step[] = folded.steps.map((snap) => {
    const done = snap.turns.filter((turn) => turn.endedAt !== undefined);
    const live = snap.turns.find((turn) => turn.endedAt === undefined) ?? null;
    const promise = snap.expected.map((typed) => ({ id: `line:${typed.line}`, text: typed.text }));
    // A rewind or rollback takes messages out of the record: the host withdraws them.
    const now = new Set(promise.map((p) => p.id));
    const withdraw = [...before].filter((id) => !now.has(id));
    before = now;
    // A running turn that ends on a question waits on a person: its process so far is a finished segment.
    const waiting = (turn: TranscriptTurn) => {
      const last = turn.items.at(-1) as { title?: string; toolName?: string } | undefined;
      return isQuestionOrPlanToolName(last?.toolName ?? last?.title);
    };
    const processes: Record<string, 'live' | 'done'> = {};
    for (const turn of snap.turns) processes[`${turn.id}:process`] = turn.endedAt === undefined && !waiting(turn) ? 'live' : 'done';
    return {
      note: `record lines 1-${snap.lines}`,
      promise,
      withdraw,
      processes,
      settle: true,
      apply: ({ state }) => {
        state.transcript.history.seed(done);
        state.transcript.activeTurn.set(live);
      },
    };
  });
  return { id: folded.name, sources: [folded.name], tail: 2, steps };
}

/**
 * The same record opened later in one go: the page mounts on the whole record, as a reader reopening the session sees
 * it. Replayed prefix by prefix, a bubble that was once the newest stays expanded; opened cold it is folded.
 */
export function recordOpenScenario(folded: Parameters<typeof recordScenario>[0]): Scenario {
  const last = folded.steps.at(-1)!;
  const replay = recordScenario({ ...folded, steps: [last] });
  return { ...replay, id: `${folded.name}@open` };
}
