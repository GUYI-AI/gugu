/**
 * 只给这个目录下的单测用的小件。不导出到 barrel，产品路径上没有调用者。
 */
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns';
import { TIMELINE_SEGMENT_TURNS, type RecordEntry, type StoredTurn, type TimelineSegment, type TimelineTurnStore } from './contract';
import { turnFacts, type TurnFacts } from './turn-facts';
import { AcpTranscriptParser } from '../acp/reducer';

export type ToolItemView = TranscriptItem & { status: 'running' | 'done' | 'error' };

/** 把若干轮压平成一串条目（工具组和嵌套子调用一并展开）。 */
export function collectItems(turns: readonly TranscriptTurn[]): TranscriptItem[] {
  const out: TranscriptItem[] = [];
  const visit = (items: readonly TranscriptItem[]): void => {
    for (const item of items) {
      out.push(item);
      const children = (item as { children?: TranscriptItem[] }).children;
      if (children?.length) visit(children);
    }
  };
  for (const turn of turns) visit(turn.items);
  return out;
}

/** 一条**内容**记录（带 `event`）。边界条没有 event，靠这个类型把它挡在外面。 */
export type ContentEntry = Extract<RecordEntry, { event: object }>;

/** 只要内容条。用例断言解码结果时用它，免得每处都判一次 event 在不在。 */
export function contentEntries(entries: readonly RecordEntry[]): ContentEntry[] {
  return entries.filter((entry): entry is ContentEntry => entry.event !== undefined);
}

/** 只要边界条。 */
export function boundaryEntries(
  entries: readonly RecordEntry[]
): Array<Extract<RecordEntry, { boundary: object }>> {
  return entries.filter(
    (entry): entry is Extract<RecordEntry, { boundary: object }> => entry.boundary !== undefined
  );
}

/** Native fixture characterization: event identity, order, timestamps, boundaries and visible state. */
export function recordProjection(entries: readonly RecordEntry[]) {
  const parser = new AcpTranscriptParser({ sessionId: 'native-fixture' });
  const records = entries.map((entry) => {
    const at = entry.at ?? 1;
    if (entry.boundary) {
      const boundary = entry.boundary;
      parser.settleTurn(boundary.kind === 'turn_aborted'
        ? { kind: 'cancelled', reason: 'cancelled' }
        : boundary.kind === 'turn_failed'
          ? { kind: 'error', reason: 'prompt_failed' }
          : { kind: 'done', reason: boundary.stopReason ?? 'end_turn' }, at);
      return JSON.stringify({ key: entry.key, at: entry.at, boundary });
    }
    const event = entry.event;
    if (!event) return JSON.stringify({ key: entry.key, at: entry.at, committed: entry.committed });
    parser.pushEvent(event, at);
    return JSON.stringify({ key: entry.key, at: entry.at, event });
  });
  return {
    records,
    turns: [...parser.history, ...(parser.activeTurn ? [parser.activeTurn] : [])].map((turn) => JSON.stringify(turn)),
    agents: parser.agents.map((agent) => JSON.stringify(agent)),
  };
}

/** 一次读了 turn store 的什么:读的是哪几轮(整轮读出来的),按次序。 */
export type StoreRead = { what: 'read' | 'outline' | 'began' | 'find' | 'pictures' | 'echoes'; seqs: number[] };

/** 内存里的 turn store:每个 segment 存它依次追加的各段,同一个位置后写的算数。`reads` 记下每次读了哪些轮。 */
export function memoryTurnStore(): TimelineTurnStore & { segments: Map<string, string[]>; reads: StoreRead[] } {
  const segments = new Map<string, string[]>();
  const reads: StoreRead[] = [];
  const parts = (generation: string, segment: number) => (segments.get(`${generation}/${segment}`) ?? []).map((one) => JSON.parse(one) as TimelineSegment);
  const all = (generation: string, segment: number) => {
    const bySeq = new Map<number, StoredTurn>();
    for (const { turns } of parts(generation, segment)) for (const one of turns) bySeq.set(one.turn.seq, one);
    return [...bySeq.values()].sort((a, b) => a.turn.seq - b.turn.seq);
  };
  const within = (generation: string, from: number, to: number) => {
    const out: StoredTurn[] = [];
    for (let segment = Math.floor(from / TIMELINE_SEGMENT_TURNS); segment * TIMELINE_SEGMENT_TURNS < to; segment += 1) {
      if (!segments.has(`${generation}/${segment}`)) throw Object.assign(new Error(`no segment ${generation}/${segment}`), { code: 'ENOENT' });
      out.push(...all(generation, segment).filter(({ turn }) => turn.seq >= from && turn.seq < to));
    }
    return out;
  };
  const facts = (generation: string, to: number): { seq: number; facts: TurnFacts }[] => [...segments.keys()]
    .flatMap((key) => key.startsWith(`${generation}/`) ? all(generation, Number(key.slice(generation.length + 1))) : [])
    .filter(({ turn }) => turn.seq < to).map((one) => ({ seq: one.turn.seq, facts: turnFacts(one) }));
  const note = (what: StoreRead['what'], seqs: number[]) => { reads.push({ what, seqs }); };
  return {
    segments,
    reads,
    async append(generation, segment, data) {
      const key = `${generation}/${segment}`;
      segments.set(key, [...(segments.get(key) ?? []), JSON.stringify(data)]);
    },
    async has(generation, segment) { return segments.has(`${generation}/${segment}`); },
    async read(generation, from, to) {
      const turns = within(generation, from, to);
      note('read', turns.map(({ turn }) => turn.seq));
      return turns;
    },
    async outline(generation, from, to) {
      const turns = within(generation, from, to);
      note('outline', turns.map(({ turn }) => turn.seq));
      return turns.map((one) => turnFacts(one).outline);
    },
    async began(generation, segment) {
      note('began', []);
      return all(generation, segment).map((one) => ({ seq: one.turn.seq, from: turnFacts(one).from }));
    },
    async find(generation, name, below) {
      note('find', []);
      const seqs = facts(generation, below).filter((one) => one.facts.names.includes(name)).map(({ seq }) => seq);
      return seqs.length ? Math.max(...seqs) : null;
    },
    async pictures(generation, _seq, itemId) {
      note('pictures', []);
      return [...segments.keys()].filter((key) => key.startsWith(`${generation}/`))
        .flatMap((key) => parts(generation, Number(key.slice(generation.length + 1)))).flatMap(({ images }) => images)
        .findLast(([id]) => id === itemId)?.[1];
    },
    async echoes(generation, input, from, to) {
      note('echoes', []);
      return facts(generation, to).filter(({ seq }) => seq >= from).flatMap(({ seq, facts: { id: turn, echoes } }) => echoes
        .filter(({ ids, sources }) => ids.includes(input.id) || (input.sources.length > 0 && input.sources.every((id) => sources.includes(id))))
        .map(({ id, native }) => ({ seq, turn, id, native })));
    },
  };
}
