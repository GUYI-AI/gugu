// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { keepUnchangedUnits, type RenderUnit } from './core/units';
import type { projectTier as projectTierType } from './state/flatten';
import { createChatContext, createChatState, createChatView, type TranscriptTurn } from './index';

const counts = vi.hoisted(() => ({ committed: [] as RenderUnit[], flattens: 0, flattenMs: 0, reconcileMs: 0, visited: 0, sweeps: 0, rebuilt: 0, flatCopies: 0, tierMs: 0, groupMs: 0, emittedMs: 0, last:undefined as Parameters<typeof projectTierType> | undefined }));
vi.mock('./state/committed-groups', async load => {
  const actual = await load<typeof import('./state/committed-groups')>();
  return { ...actual, readCommittedGroup: (...args: Parameters<typeof actual.readCommittedGroup>) => {
    const start = performance.now();
    const project = args[6];
    args[6] = (...parameters) => {
      const t = performance.now();
      const value = project(...parameters);
      counts.emittedMs += performance.now() - t;
      return value;
    };
    const result = actual.readCommittedGroup(...args);
    counts.groupMs += performance.now() - start;
    return result;
  }};
});
vi.mock('./state/flatten', async load => {
  const actual = await load<typeof import('./state/flatten')>();
  return { ...actual,
    flattenTier: (...args: Parameters<typeof actual.flattenTier>) => {
      const start = performance.now();
      const result = actual.flattenTier(...args);
      if (args[0].length > 1) { counts.flattens++; counts.flattenMs += performance.now() - start; }
      return result;
    },
    projectTier: (...args: Parameters<typeof actual.projectTier>) => {
      const start = performance.now();
      const units = actual.projectTier(...args);
      counts.tierMs += performance.now() - start;
      const pass = args[6];
      counts.last = args;
      if (pass) counts.sweeps++;
      if (pass) for (const [id, entry] of pass.next) {
        counts.visited++;
        if (pass.previous.get(id) !== entry) counts.rebuilt++;
        counts.flatCopies += entry.output.units.length;
      }
      return units;
    },
    makeUnitsView: (...args: Parameters<typeof actual.makeUnitsView>) => {
      counts.committed = args[0];
      return actual.makeUnitsView(...args);
    },
  };
});
vi.mock('./core/units', async load => {
  const actual = await load<typeof import('./core/units')>();
  return { ...actual, keepUnchangedUnits: (...args: Parameters<typeof actual.keepUnchangedUnits>) => {
    const start = performance.now();
    const result = actual.keepUnchangedUnits(...args);
    counts.reconcileMs += performance.now() - start;
    return result;
  }};
});

function sampleTurns(length: number): TranscriptTurn[] {
  return Array.from({ length }, (_, seq) => {
    const id = 'turn-' + seq;
    const steps = seq < 2 || seq === length - 1 ? Array.from({ length: 12 }, (_, i) => ({
      kind: 'execute-tool-call' as const, id: id + '-step-' + i, toolCallId: id + '-step-' + i,
      seq: i * 2 + 1, parentToolCallId: null, title: 'Read ' + i, command: 'cat file-' + i,
      status: 'running' as const, outputText: 'line of command output\n'.repeat(30),
    })).flatMap((tool, i): TranscriptTurn['items'] => [tool, { id: id + '-note-' + i,
      kind: 'message', role: 'assistant', seq: i * 2 + 2, text: 'Checkpoint ' + i }]) : [];
    return { id, seq, initiator: 'user', outcome: { kind: 'done' }, items: [
      { id: id + '-in', kind: 'message', role: 'user', seq: 0, text: 'Question ' + seq },
      ...steps,
      { id: id + '-out', kind: 'message', role: 'assistant', seq: steps.length + 1, text: 'Answer ' + seq },
    ] };
  });
}

function changes<T>(before: Map<string, T>, after: Map<string, T>) {
  return { before: before.size, after: after.size, replaced: [...after].filter(([id, next]) => before.has(id) && before.get(id) !== next).length,
    inserted: [...after.keys()].filter(id => !before.has(id)).length, removed: [...before.keys()].filter(id => !after.has(id)).length };
}

function dom(host: HTMLElement, selector: string, key: (element: HTMLElement) => string) {
  return new Map([...host.querySelectorAll<HTMLElement>(selector)].map(el => [key(el), el]));
}

// Count time inside DOM mutators, with nested calls charged only to the outer call.
function domWrites() {
  const undo: (() => void)[] = [];
  const stats = { ms: 0, calls: 0 };
  let busy = false;
  function wrap(owner: object, name: string, field: 'value' | 'set') {
    const original = Object.getOwnPropertyDescriptor(owner, name);
    const call = original?.[field];
    if (!original?.configurable || typeof call !== 'function') return;
    Object.defineProperty(owner, name, { ...original, [field]: function(this: unknown, ...args: unknown[]) {
      if (busy) return Reflect.apply(call, this, args);
      busy = true;
      const start = performance.now();
      try { return Reflect.apply(call, this, args); }
      finally { stats.ms += performance.now() - start; stats.calls++; busy = false; }
    } });
    undo.push(() => Object.defineProperty(owner, name, original));
  }
  const methods: [object, string[]][] = [
    [Node.prototype, ['appendChild', 'insertBefore', 'removeChild', 'replaceChild', 'cloneNode']],
    [Element.prototype, ['setAttribute', 'removeAttribute', 'append', 'prepend', 'remove', 'replaceChildren']],
    [Document.prototype, ['createElement', 'createElementNS', 'createTextNode']],
    [CSSStyleDeclaration.prototype, ['setProperty', 'removeProperty']],
  ];
  for (const [owner, names] of methods) for (const name of names) wrap(owner, name, 'value');
  for (const [owner, name] of [[Node.prototype, 'textContent'], [Node.prototype, 'nodeValue'],
    [CharacterData.prototype, 'data'], [Element.prototype, 'innerHTML'], [Element.prototype, 'className'],
    [CSSStyleDeclaration.prototype, 'cssText']] as const) wrap(owner, name, 'set');
  return { stats, stop: () => undo.reverse().forEach(fn => fn()) };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function stubView() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('requestIdleCallback', () => 1);
  vi.stubGlobal('cancelIdleCallback', () => {});
  class Observer { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [], ready: Promise.resolve() } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    { font: '', measureText: (text: string) => ({ width: text.length * 7 }) } as unknown as RenderingContext);
  return () => {
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(performance.now());
  };
}

it('preserves unrelated rows after a settled tool fold and a status revision', async () => {
  const frames = stubView();
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(640);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(820);
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 820, 640)] as unknown as DOMRectList);
  const nextPaint = () => { for (let i = 0; i < 4; i++) frames(); };
  const size = Number(process.env.AIR_ROW_COUNT ?? 64);
  const turns = sampleTurns(size);
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context);
  state.transcript.history.seed(turns);
  for (const seq of [0, 1, size - 1]) state.viewState.setCollapsed('turn-' + seq + ':process', true);
  const host = document.body.appendChild(document.createElement('div'));
  const view = createChatView({ context, state, parent: host, stickToBottom: false, commands: {} });
  const read = () => ({
    topUnits: new Map(counts.committed.map(unit => [unit.id, unit])),
    nestedUnits: new Map(counts.committed.flatMap(unit => (unit.children ?? []).map(child => [child.id, child] as const))),
    topDOM: dom(host, '[data-chat-rows] > [data-index]', el => {
      const leaf = el.querySelector<HTMLElement>('[data-row-kind]');
      return leaf ? leaf.dataset.itemId! + '/' + leaf.dataset.rowKind! : 'index/' + el.dataset.index;
    }),
    nestedDOM: dom(host, '[data-process-step]', el => el.dataset.itemId!),
  });
  const writes = domWrites();
  try {
    nextPaint();
    const mounted = host.querySelector<HTMLElement>('[data-process-step][data-item-id*="-step-"]');
    expect(mounted, 'the mounted fixture must contain a process step').not.toBeNull();
    const target = mounted!.dataset.itemId!;
    const turn = turns.find(t => t.items.some(item => item.kind === 'execute-tool-call' && target.includes(item.id)));
    const origin = turn?.items.filter(item => item.kind === 'execute-tool-call' && target.includes(item.id)).sort((a,b) => b.id.length - a.id.length)[0];
    expect(origin, target).toBeDefined();
    const control = mounted!.querySelector<HTMLElement>('[data-collapse-id]');
    const foldKey = control?.dataset.collapseId;
    expect(foldKey).toBeTruthy();
    const results = [];
    for (const action of ['fold', 'status-closed', 'status-open']) {
      if (action === 'status-open') {
        state.transcript.history.seed(turns);
        state.viewState.setCollapsed(foldKey!, true);
        nextPaint();
      }
      const before = read();
      const leaf = () => host.querySelector<HTMLElement>('[data-conversation-step="' + origin!.id + '"]');
      if (action === 'status-open') {
        expect(leaf(), 'open run shows the target tool').not.toBeNull();
        expect(leaf()!.querySelector('svg'), 'running tool has no failure icon').toBeNull();
      }
      counts.flattens = counts.flattenMs = counts.reconcileMs = counts.visited = counts.sweeps = counts.rebuilt = counts.flatCopies = counts.tierMs = counts.emittedMs = counts.groupMs = 0;
      writes.stats.ms = writes.stats.calls = 0;
      const start = performance.now();
      if (action === 'fold') control!.click();
      else state.transcript.history.seed(turns.map(t => t !== turn ? t : { ...t, items: t.items.map(item => item.id !== origin!.id ? item : { ...item, status: 'error' }) } as TranscriptTurn));
      nextPaint();
      const elapsedMs = performance.now() - start;
      const domMs = writes.stats.ms, domCalls = writes.stats.calls, productCompareMs = counts.reconcileMs;
      const after = read();
      if (action === 'status-open') {
        const changed = [...after.nestedUnits.values()].filter(row => row.itemId === origin!.id);
        const rendered = [...host.querySelectorAll<HTMLElement>('[data-process-step]')].filter(el => el.dataset.itemId === origin!.id);
        expect(changed.map(row => [row.kind, (row.data as {status?:string}).status])).toEqual([['tool', 'error']]);
        expect(rendered).toHaveLength(1);
        expect(rendered[0].querySelector('[data-slot="tool-call-error-mark"]')).toBeTruthy();
      }
      const candidate = [...after.topUnits.values()].map(row => {
        if (!row.children) return row;
        const children = [...row.children];
        return { ...row, children, data: row.kind === 'conversation-process-steps' ? { ...(row.data as object), units: children } : row.data };
      });
      const comparisonStart = performance.now();
      const reused = keepUnchangedUnits([...before.topUnits.values()], candidate);
      const standaloneCompareMs = performance.now() - comparisonStart;
      results.push({ action, size, elapsedMs, visited:counts.visited, sweeps:counts.sweeps, rebuilt:counts.rebuilt, flatCopies:counts.flatCopies, tierMs:counts.tierMs, groupMs:counts.groupMs, emittedMs:counts.emittedMs, flattenMs: counts.flattenMs, reconcileMs: productCompareMs, domMs, domCalls, standaloneCompareMs, standaloneReused: reused.filter(row => before.topUnits.get(row.id) === row).length, flattens: counts.flattens,
        topUnits: changes(before.topUnits, after.topUnits), nestedUnits: changes(before.nestedUnits, after.nestedUnits),
        topDOM: changes(before.topDOM, after.topDOM), nestedDOM: changes(before.nestedDOM, after.nestedDOM) });
      expect(counts.visited).toBe(size);
      expect(counts.rebuilt).toBeLessThan(10);
      expect(changes(before.nestedDOM, after.nestedDOM).replaced).toBe(action === 'status-open' ? 1 : 0);
      expect(after.topDOM.size).toBeGreaterThan(0);
      if (action === 'fold') {
        expect(state.viewState.isCollapsed(foldKey!)).toBe(true);
        state.viewState.setCollapsed(foldKey!, false);
        nextPaint();
      }
    }
    if (process.env.AIR_MEASURE_KEYS) {
      const { readCommittedGroup } = await vi.importActual<typeof import('./state/committed-groups')>('./state/committed-groups');
      const [groups, ctx, segmenters, defs, initial, , pass] = counts.last!;
      const times: number[] = [], copyTimes: number[] = [];
      const noMiss = () => { throw new Error('Unchanged key missed'); };
      for (let round = 0; round < 46; round++) {
        const next = new Map(), keys = { previous: pass!.next, next, folds: pass!.folds };
        let seam = initial;
        const start = performance.now();
        for (const group of groups) seam = readCommittedGroup(group, ctx, segmenters, defs, seam, keys, noMiss).seam;
        const split = performance.now();
        const rows: RenderUnit[] = [];
        for (const record of next.values()) for (const row of record.output.units) rows.push(row);
        const end = performance.now();
        expect(next.size).toBe(size);
        expect(rows.length).toBe(counts.committed.length);
        if (round >= 6) { times.push(split-start); copyTimes.push(end-split); }
      }
      const stats = (v: number[]) => { v.sort((a,b)=>a-b); return { n:v.length, median:(v[19]+v[20])/2, p95:v[37] }; };
      console.info('REAL_KEY_SWEEP', JSON.stringify({groups:size, keys:stats(times), copy:stats(copyTimes)}));
    }
    counts.sweeps = counts.visited = counts.rebuilt = 0;
    const streamTurn: TranscriptTurn = { id: 'stream-turn', seq: size, initiator: 'user', items: [
      { kind: 'message', id: 'stream-user', seq: 0, role:'user', text:'stream test' },
      { kind: 'message', id: 'stream-reply', seq: 1, role:'assistant', text:'' },
    ] };
    for (let i = 1; i <= 32; i++) {
      state.transcript.activeTurn.set({ ...streamTurn, items:[streamTurn.items[0],
        { kind:'message', id:'stream-reply', seq:1, role:'assistant', text:'x'.repeat(i) }] }, 'generating');
      nextPaint();
    }
    expect(counts.sweeps).toBe(0);
    state.transcript.activeTurn.commit('done');
    nextPaint();
    console.info('SWEEP_FREQUENCY', JSON.stringify({ streamUpdates:32, duringStream:0, commits:1,
      commitSweeps:counts.sweeps, visited:counts.visited, rebuilt:counts.rebuilt }));
    expect(counts.sweeps).toBe(1);
    console.info('ROW_COUNTS', JSON.stringify(results));
  } finally { writes.stop(); view.dispose(); state.dispose(); context.dispose(); host.remove(); }
}, 90000);
