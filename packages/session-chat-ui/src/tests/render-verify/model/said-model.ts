/**
 * M — the model of one element kind, `said` (something a person sent), judged on α against the truth.
 *
 * Truth: what the record holds (E facts read so far), and the host's rows (its queue and receipts). Default red: an
 * element state no evidence allows, a fact no element shows, or a move the edge table does not hold is a violation.
 *
 * Layer 1 (skeleton): permission (each state needs its evidence), obligation (each fact is shown, once), one element per
 * id, and moves only along recorded edges. Layer 2 (geometry) is judged in the browser on the same elements; layer 3
 * (equivalence and accounting) compares α of the live page with α of a page opened on the same truth.
 */
import type { SaidState } from '@session-chat/state/rv-marker';
import type { Element } from './alpha';
import type { SaidFact } from './evidence';

export type HostRow = 'queued' | 'dispatching' | 'gone' | 'failed' | 'unknown';
export type Truth = {
  /** Facts whose line the page has been given; `partial`: only some of the line's entries yet (it may be shown, not owed). */
  record: readonly (SaidFact & { partial?: boolean })[];
  /** The host's rows by source id, in its queue order; `gone`: the host settled it as taken and no longer lists it. */
  host: ReadonlyMap<string, HostRow>;
};
export type Violation = { layer: 1 | 2 | 3; rule: string; detail: string };

const ids = (e: Element) => e.id.split(',');
/** The element that shows a fact: by source id, or typed words by the same words. */
export const shows = (e: Element, fact: SaidFact) => ids(e).includes(fact.id) || (fact.id.startsWith('typed:') && e.text.slice(0, 24) === fact.words);

/** Which states each piece of evidence allows (permission). */
function allowed(e: Element, truth: Truth): boolean {
  const rows = ids(e).map((id) => truth.host.get(id));
  const recorded = truth.record.some((fact) => !fact.rewound && shows(e, fact));
  const held = rows.some((row) => row === 'queued' || row === 'dispatching');
  const by: Record<SaidState, boolean> = {
    held,
    sending: held,
    // Taken: the host let it go as taken and the record has no copy yet. Its only evidence is the host's past row.
    taken: !recorded && rows.some((row) => row === 'gone'),
    // The record's copy is itself the evidence the agent took it in (Claude writes it then), whatever the host's row.
    echoed: recorded,
    'echoed-unknown': recorded && rows.some((row) => row === 'unknown'),
    failed: !recorded && rows.some((row) => row === 'failed' || row === 'unknown'),
  };
  return by[e.state];
}

export function judge(elements: readonly Element[], truth: Truth): Violation[] {
  const out: Violation[] = [];
  const seen = new Set<string>();
  for (const e of elements) {
    if (seen.has(e.id)) out.push({ layer: 1, rule: 'one-per-id', detail: `${e.id} drawn twice` });
    seen.add(e.id);
    if (!allowed(e, truth)) out.push({ layer: 1, rule: 'permission', detail: `${e.id} is ${e.state} without evidence ("${e.text.slice(0, 24)}"; the record holds ${truth.record.map((f) => f.words).join(' | ') || 'nothing'})` });
  }
  // The same words typed twice are two facts and two elements: count by what identifies them.
  const owed = new Map<string, { fact: SaidFact; n: number }>();
  for (const fact of truth.record) {
    if (fact.rewound || fact.partial) continue;
    const key = fact.id.startsWith('typed:') ? `words:${fact.words}` : fact.id;
    owed.set(key, { fact, n: (owed.get(key)?.n ?? 0) + 1 });
  }
  for (const { fact, n } of owed.values()) {
    const shown = elements.filter((e) => shows(e, fact)).length;
    if (shown !== n) out.push({ layer: 1, rule: 'obligation', detail: `"${fact.words}" (${fact.id}, line ${fact.line}) owed ${n}, shown ${shown}; on the page: ${elements.map((e) => e.text.slice(0, 24)).join(' | ')}` });
  }
  for (const [id, row] of truth.host) {
    if (row !== 'queued' && row !== 'dispatching') continue;
    const n = elements.filter((e) => ids(e).includes(id)).length;
    if (n !== 1) out.push({ layer: 1, rule: 'obligation', detail: `host row ${id} (${row}) shown ${n} times` });
  }
  return out;
}

/** Layer 3, accounting: the elements that show the record's facts are in the record's order. */
export function recordOrder(elements: readonly Element[], truth: Truth): Violation[] {
  const facts = truth.record.filter((fact) => !fact.rewound);
  const lines = elements.flatMap((e) => facts.filter((fact) => shows(e, fact)).map((fact) => fact.line));
  const back = lines.findIndex((line, i) => i > 0 && line < lines[i - 1]!);
  return back < 0 ? [] : [{ layer: 3, rule: 'record-order', detail: `drawn lines ${lines.join(',')}` }];
}

/** Layer 3, accounting: what only the host holds is in the host's queue order. */
export function queueOrder(elements: readonly Element[], truth: Truth): Violation[] {
  const queue = [...truth.host.keys()];
  const held = elements.filter((e) => !truth.record.some((fact) => shows(e, fact))).flatMap((e) => ids(e).filter((id) => truth.host.has(id)));
  const at = held.map((id) => queue.indexOf(id));
  const back = at.findIndex((q, i) => i > 0 && q < at[i - 1]!);
  return back < 0 ? [] : [{ layer: 3, rule: 'queue-order', detail: `drawn ${held.join(' | ')}, queued ${queue.join(' | ')}` }];
}

/**
 * Layer 3, accounting: everything said is drawn in the order it arrived (owner, 12-08: messages read in arrival order),
 * including what only the host knows of (taken, with no copy in the record). `arrival` gives an element's time, or
 * undefined when nothing tells it.
 */
export function arrivalOrder(elements: readonly Element[], arrival: (e: Element) => number | undefined): Violation[] {
  const timed = elements.flatMap((e) => { const at = arrival(e); return at === undefined ? [] : [{ e, at }]; });
  const back = timed.findIndex((x, i) => i > 0 && x.at < timed[i - 1]!.at);
  return back < 0 ? [] : [{ layer: 3, rule: 'arrival-order', detail: `${timed[back]!.e.id} arrived before ${timed[back - 1]!.e.id} and is drawn after it` }];
}

/** Layer 3, equivalence: the live page's α equals α of a page opened now on the same truth (state, content, order). */
export function equivalence(live: readonly Element[], cold: readonly Element[]): Violation[] {
  // Which elements, in which state, with which words; their order is the accounting rules' to judge.
  const key = (e: Element) => `${e.id}:${e.state}:${e.hash}`;
  const a = live.map(key).sort().join('\n'), b = cold.map(key).sort().join('\n');
  return a === b ? [] : [{ layer: 3, rule: 'equivalence', detail: `live ${live.map(key).join(' | ')}\n  cold ${cold.map(key).join(' | ')}` }];
}

/** One move of an element between two updates; `absent` is not drawn. */
export type Move = `${SaidState | 'absent'}→${SaidState | 'absent'}`;

/** Moves by what was sent (a source id; one message can carry several), else by the element's own id. */
export function moves(before: readonly Element[], after: readonly Element[]): { id: string; move: Move; was?: Element }[] {
  const holder = (list: readonly Element[], id: string) => list.find((e) => ids(e).includes(id));
  const all = new Set([...before, ...after].flatMap(ids));
  return [...all].flatMap((id) => {
    const was = holder(before, id), now = holder(after, id);
    const from = was?.state ?? 'absent', to = now?.state ?? 'absent';
    return from === to ? [] : [{ id, move: `${from}→${to}` as Move, was }];
  });
}

/**
 * The edge table: the moves recording mode (RV_RECORD) walked on dev, each reviewed. Staying put is not a move; a move
 * not listed here is a violation (default red). The moves in REWIND are legal only when a rewind dropped the line
 * (checked by the drivers): the record's copy goes, and a row the host still holds is drawn again (v2: when the record
 * changes generation, the host's held rows stay).
 *
 *   state layer, 10 Claude records × 200 interleavings, seed 42:
 *   absent→echoed    6637   read from the record
 *   absent→sending   1800   the host queued it; its receipt is in flight
 *   sending→echoed   1800   the record's copy took its place
 *   echoed→absent    1237   a rewind dropped its line
 *   browser layer, hand-cut scenarios:
 *   held→echoed         2   a session's first input, no receipt yet, then the record's copy (first-message-*)
 *   absent→held             the host shows an input it holds, no receipt yet (a move from absent: not judged on the page)
 *   by the rewind default, not walked yet: echoed→sending
 *   state layer with a lost echo (one delivery whose line never comes), seed 42:
 *   sending→taken       7   the host settled it and the record has no copy (#4855's case)
 *   with the host's inserts (#5882), by the rewind default:
 *   echoed→taken            a rewind dropped its line while the host still holds it as taken (no turn that ended showed it)
 *
 * Not walked, so not legal: anything else into `taken` (in clean runs the host keeps a receipt in flight until the
 * record has the copy, 12-07 juma3), sending→failed and failed→sending (the corpus has no failed receipt).
 */
export const EDGES: ReadonlySet<Move> = new Set<Move>([
  'absent→echoed', 'absent→sending', 'sending→echoed', 'echoed→absent', 'echoed→sending', 'held→echoed', 'absent→held', 'sending→taken',
  'echoed→taken',
]);
export const REWIND: ReadonlySet<Move> = new Set<Move>(['echoed→absent', 'echoed→sending', 'echoed→taken']);

/**
 * Layer 2 on the row list: an element that changes state keeps its place, the same elements before it (those drawn
 * both times). On the page this is its box; on the row list, its neighbours.
 */
export function placeKept(before: readonly Element[], after: readonly Element[]): Violation[] {
  const out: Violation[] = [];
  const both = (id: string) => before.some((e) => e.id === id) && after.some((e) => e.id === id);
  for (const e of after) {
    const was = before.find((b) => b.id === e.id);
    if (!was || was.state === e.state) continue;
    const ahead = (list: readonly Element[]) => list.slice(0, list.findIndex((x) => x.id === e.id)).map((x) => x.id).filter(both).join(',');
    // By move, so a candidate on one move (reported until reproduced in the product) leaves the others gated.
    const rule = `edge-place ${was.state}→${e.state}`;
    if (ahead(before) !== ahead(after)) out.push({ layer: 2, rule, detail: `${e.id} ${was.state}→${e.state} moved: before it ${ahead(before) || 'nothing'}, now ${ahead(after) || 'nothing'}` });
  }
  return out;
}
