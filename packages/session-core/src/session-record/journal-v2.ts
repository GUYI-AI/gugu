import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { TranscriptSessionNotice } from '../acp/models/turns/session-notice';
import { ownMessageId } from '../acp/native-prompt';

/**
 * @@@journal-v2 - gugu's journal holds only what gugu alone knows, and refers to the agent's transcript for the rest
 * (timeline = f(transcript, journal)). A turn line holds the turn's own fields and its items in the order drawn, each
 * either gugu's own item whole (`{o}`: a sent message, a notice, a restart separator, an owner notification) or a
 * reference to an item the agent numbered (`{r}`), with the item's shell (kind, id, seq, status: no words, no output,
 * no picture) for placing and matching it. The words are taken from the transcript where the fold reads it
 * (`resolveJournalTurn`); a line written again for the same key replaces the earlier one, which is how what the
 * transcript turned out not to hold is filled in from what the runtime drew (`final`: nothing more will be filled).
 */
/**
 * @@@journal-version - 3: a turn line names the record its references are into (`src`, the `seq` of a `source` line
 * before it), and a turn line with no `src` holds no reference. A file of format 2 said only that the agent kept some
 * record (`recorded`); it is migrated (`journalV3Lines`) before anything reads or writes it.
 * 4: a Claude compaction is referred to by the transcript line that records it, which the adapter names live
 * (`recordId` on the compaction event). A file of format 3 referred to it by the adapter's own id, which no transcript
 * holds (gugu-dev#2927); it is migrated (`journalV4Lines`) as format 2 is.
 */
export const JOURNAL_VERSION = 4;

/** Which of an agent message's words a reference takes: its thinking, or its text. */
type JournalRefType = 'thinking' | 'text';

/**
 * A reference, as kept on the item shell it stands for (`_meta.guguRef`): `r` the identity key (`tool:<call id>`,
 * `done:<call id>`, `message:<agent's id>`, `compaction:<id>`); `t` for a message, which of its words; `from`/`to`
 * where a message sent into the turn cut it (characters of its words of that type, joined in the transcript's order);
 * `len` (on the last piece of a message) how many characters of its words of that type were drawn, so words the
 * transcript holds fewer of count as missing (D4); `final` nothing more
 * will be filled in for it.
 */
type JournalRef = { r: string; t?: JournalRefType; from?: number; to?: number; len?: number; final?: true };

export type JournalElement = { o: TranscriptItem } | (JournalRef & { s: TranscriptItem });

/** The lines of a v2 journal file (`<session id>.v2.jsonl`), by `k`. */
export type JournalV2Line =
  | { k: 'head'; v: typeof JOURNAL_VERSION; journalId: string; sessionId: string; createdAt: number; prefix?: { v1: string; size: number } }
  /**
   * A record turns refer into by its `seq` (`src`): `JournalSource`. A later line of the same `seq` is that record again,
   * its `path` learned since (it had none), and takes its place, as a turn line of the same key does. Another path for
   * the same agent session is another record, another `seq`: a turn keeps referring to the file it was written into.
   */
  | ({ k: 'source'; seq: number; at: number } & JournalSource)
  /** `src`: the `source` line of the record its references are into; none: it holds no reference. */
  | { k: 'turn'; key: string; at: number; src?: number; turn: JournalTurnBody }
  /** A revert to the person's message `anchor` (its `revertAnchor`); none there: the turns from `startedAt` on. */
  | { k: 'revert'; anchor: string; startedAt?: number | null; at: number }
  /**
   * Second line only, after the head: the history the file goes on from, converted to v2 lines (`file`, beside it), in
   * place of the v1 file and size its head names (`from`).
   */
  | { k: 'base'; file: string; from: { v1: string; size: number } };

/** A record: the agent session its harness ran (`providerSessionId`), and the file the harness said it writes (`path`). */
export type JournalSource = { harness: string; providerSessionId: string; path?: string };

/**
 * A format 2 journal file's lines as format 3 (`JOURNAL_VERSION`), one at a time. Its head says 3; `source`, the record
 * its turns referred to, which a format 2 file never named, is the `source` line of seq 0 after the head (and after its
 * `base` line); each turn line that said `recorded` and holds a reference refers into it (`src: 0`). No `source`: those
 * turns keep their references with no `src`, a record nobody can name. A base file (no head) has only its turn lines
 * changed; a format 3 line is passed on as it is, so migrating twice changes nothing. Format 4 follows (`journalV4Lines`).
 */
export async function* journalV3Lines(lines: AsyncIterable<string> | Iterable<string>, source: JournalSource | null, at: number): AsyncGenerator<string> {
  const registered = source ? JSON.stringify({ k: 'source', seq: 0, at, ...source } satisfies JournalV2Line) : null;
  let insert: string | null = null;
  for await (const raw of lines) {
    if (!raw.trim()) continue;
    const line = JSON.parse(raw) as { k: string; key: string; at: number; v?: number; recorded?: true; turn: JournalTurnBody };
    if (insert !== null && line.k !== 'base') { yield insert; insert = null; }
    if (line.k === 'head' && line.v === 2) {
      yield JSON.stringify({ ...line, v: 3 });
      insert = registered;
      continue;
    }
    if (line.k === 'turn' && line.recorded) {
      // Written before a line kept its record whole or not: one that refers into it names it, as it was read then.
      yield JSON.stringify(turnLine(line.key, line.at, line.turn, source && line.turn.items.some((element) => 'r' in element) ? 0 : null));
      continue;
    }
    yield raw;
  }
  if (insert !== null) yield insert;
}

/**
 * A format 3 journal file's lines as format 4 (`JOURNAL_VERSION`), one at a time. Its head says 4. In each turn line
 * that refers into a Claude record (`claude`: the `seq` of each `source` line whose harness is claude, the file's own
 * and those before it), a compaction's reference is written whole, from its shell: the shell holds all a compaction
 * draws (`SHOWN` takes none of it), as the runtime drew it, while the id it was referred to by is in no transcript.
 * A turn left with no reference names no record. A base file (no head) has its turn lines changed; a file whose head
 * says 4 is passed on as it is, so migrating twice changes nothing.
 */
export async function* journalV4Lines(lines: AsyncIterable<string> | Iterable<string>, claude: ReadonlySet<number>): AsyncGenerator<string> {
  let current = false;
  for await (const raw of lines) {
    if (!raw.trim()) continue;
    if (current) { yield raw; continue; }
    const line = JSON.parse(raw) as { k: string; v?: number; key: string; at: number; src?: number; turn: JournalTurnBody };
    if (line.k === 'head') {
      current = line.v === JOURNAL_VERSION;
      yield current ? raw : JSON.stringify({ ...line, v: JOURNAL_VERSION });
      continue;
    }
    if (line.k !== 'turn' || line.src === undefined || !claude.has(line.src)) { yield raw; continue; }
    const items = line.turn.items.map(withCompactionsWhole);
    yield JSON.stringify(turnLine(line.key, line.at, { ...line.turn, items }, items.some((element) => 'r' in element) ? line.src : null));
  }
}

/** An element with its compaction references written whole (`journalV4Lines`); a group of only whole items, whole. */
function withCompactionsWhole(element: JournalElement): JournalElement {
  if ('o' in element) return element;
  if (element.r.startsWith('compaction:')) return { o: element.s };
  if (element.s.kind !== 'tool-group') return element;
  const children = (element.s.children as unknown as JournalElement[]).map(withCompactionsWhole);
  if (children.every((child) => 'o' in child)) return { o: { ...element.s, children: children.map((child) => (child as { o: TranscriptItem }).o) } as TranscriptItem };
  return { ...element, s: { ...element.s, children } as unknown as TranscriptItem };
}

export const REF_META = 'guguRef';

/** The reference an item shell stands for, if it is one. */
function refOf(item: object): JournalRef | undefined {
  const ref = (item as { _meta?: Record<string, unknown> })._meta?.[REF_META];
  return ref && typeof ref === 'object' && typeof (ref as JournalRef).r === 'string' ? ref as JournalRef : undefined;
}

/**
 * What an item shows that the transcript holds: words, output, input as sent, pictures. A reference's shell keeps the
 * rest (kind, ids, status, times, title), which places and matches it and keeps it a valid item.
 */
const SHOWN = ['text', 'content', 'outputText', 'rawOutput', 'rawInput', 'contentBlocks', 'images', 'imageRefs', 'reasoningText'] as const;

/** An item without what it shows (`SHOWN`); a group's calls as their own shells. */
export function shellOf(item: TranscriptItem): TranscriptItem {
  const out: Record<string, unknown> = { ...item };
  for (const key of SHOWN) delete out[key];
  return out as TranscriptItem;
}

/** A shell's own fields, without the empty stand-ins for what it shows (`SHOWN`) that keep it a valid item. */
function unshown(shell: TranscriptItem): Partial<TranscriptItem> {
  const out: Record<string, unknown> = { ...shell };
  for (const key of SHOWN) delete out[key];
  return out as Partial<TranscriptItem>;
}

/** A turn line's elements as the items the fold places: references as their shells, marked with what they refer to. */
export function decodeJournalTurn(turn: Omit<TranscriptTurn, 'items'> & { items: readonly unknown[] }): TranscriptTurn | null {
  const items: TranscriptItem[] = [];
  for (const element of turn.items) {
    const item = decodeElement(element);
    if (!item) return null;
    items.push(item);
  }
  return { ...turn, items } as TranscriptTurn;
}

function decodeElement(element: unknown): TranscriptItem | null {
  if (!element || typeof element !== 'object') return null;
  const one = element as Record<string, unknown>;
  if (one.o && typeof one.o === 'object') return one.o as TranscriptItem;
  if (typeof one.r !== 'string' || !one.s || typeof one.s !== 'object') return null;
  const shell = one.s as TranscriptItem & { children?: unknown[] };
  const { s: _shell, ...ref } = one;
  const children = Array.isArray(shell.children) ? shell.children.map(decodeElement) : undefined;
  if (children?.some((child) => child === null)) return null;
  // A message's shell holds none of its words: the transcript's are drawn (`resolveJournalTurn`).
  const words = (shell.kind === 'message' || shell.kind === 'thinking') && typeof (shell as { text?: unknown }).text !== 'string' ? { text: '' } : {};
  return { ...shell, ...words, ...(children ? { children } : {}), _meta: { ...(shell as { _meta?: Record<string, unknown> })._meta, [REF_META]: ref } } as TranscriptItem;
}

/** Whether a turn holds a reference anywhere (a v2 turn line). */
export function hasRefs(turn: TranscriptTurn): boolean {
  const visit = (items: readonly TranscriptItem[]): boolean => items.some((item) =>
    refOf(item) !== undefined || (item.kind === 'tool-group' && visit(item.children as TranscriptItem[])));
  return visit(turn.items);
}

/** A turn line's turn: the turn's own fields, its items as elements. */
export type JournalTurnBody = Omit<TranscriptTurn, 'items'> & { items: JournalElement[] };

/**
 * A turn's line: it names the record `src` its runtime was writing when it committed the turn, whether or not it refers
 * into it (@@@journal-version). A turn written whole stays that record's turn, not one beside it.
 */
export function turnLine(key: string, at: number, turn: JournalTurnBody, src: number | null): Extract<JournalV2Line, { k: 'turn' }> {
  return { k: 'turn', key, at, ...(src !== null ? { src } : {}), turn };
}

/**
 * The identity key an agent gave an item, which its transcript is looked up by (`RecordIndex`): its tool call, a
 * background command's end, a compaction, its own message or thinking. None: the item is gugu's own (the person's
 * messages as gugu sent them, notices, separators, items with no number of the agent's), kept whole.
 */
function keyOf(item: TranscriptItem): { r: string; t?: JournalRefType } | null {
  const call = (item as { toolCallId?: unknown }).toolCallId;
  if (typeof call === 'string' && call) return { r: item.kind === 'background-command-done-tool-call' ? `done:${call}` : `tool:${call}` };
  if (item.kind === 'compaction' && item.compactionId) return { r: `compaction:${item.compactionId}` };
  if (item.kind === 'message' && item.role === 'user') return null;
  // A piece a sent message cut off is named after the message, `~` and the message sent (`inserts.ts`): the agent's id
  // is before that.
  const own = ownMessageId(item)?.replace(/~.*$/, '');
  return own ? { r: `message:${own}`, t: item.kind === 'thinking' ? 'thinking' : 'text' } : null;
}

const refName = (ref: { r: string; t?: JournalRefType }) => ref.t ? `${ref.r}/${ref.t}` : ref.r;

/**
 * A turn as its line holds it (`JournalV2Line` `turn`). Its agent keeps a record of it (`recorded`, the line's `src`): each item the agent
 * numbered is a reference with its shell, which the writer decides by its key alone (what the transcript holds is the
 * fold's to find, `resolveJournalTurn`); the rest is kept whole. A message a sent message cut is cut where it was
 * (`from`/`to`, characters of its words of that type in the order drawn), its last piece saying how many were drawn
 * (`len`). No record: every item is kept whole. `whole`: references written whole instead, by name (`key` or `key/type`,
 * as `FoldMissing` names them): the fill of what the transcript turned out not to hold.
 */
export function encodeJournalTurn(turn: TranscriptTurn, recorded: boolean, whole: ReadonlySet<string> = new Set()): JournalTurnBody {
  const pieces = new Map<string, number[]>();
  const count = (items: readonly TranscriptItem[]): void => {
    for (const item of items) {
      if (item.kind === 'tool-group') { count(item.children as TranscriptItem[]); continue; }
      const key = recorded ? keyOf(item) : null;
      if (!key?.t) continue;
      const name = refName(key);
      const list = pieces.get(name);
      if (list) list.push(textOf(item).length); else pieces.set(name, [textOf(item).length]);
    }
  };
  count(turn.items);
  const seen = new Map<string, number>();
  const encode = (item: TranscriptItem): JournalElement => {
    if (item.kind === 'tool-group') {
      const children = (item.children as TranscriptItem[]).map(encode);
      if (children.every((child) => 'o' in child)) return { o: item };
      return { r: `group:${item.id}`, s: { ...item, children } as unknown as TranscriptItem };
    }
    const key = recorded ? keyOf(item) : null;
    if (!key || whole.has(refName(key))) return { o: item };
    if (!key.t) return { r: key.r, s: shellOf(item) };
    const name = refName(key);
    const lengths = pieces.get(name)!;
    const index = seen.get(name) ?? 0;
    seen.set(name, index + 1);
    const from = lengths.slice(0, index).reduce((sum, one) => sum + one, 0);
    const last = index === lengths.length - 1;
    return {
      r: key.r, t: key.t,
      ...(from > 0 ? { from } : {}),
      ...(last ? { len: from + lengths[index]! } : { to: from + lengths[index]! }),
      s: shellOf(item),
    };
  };
  return { ...turn, items: turn.items.map(encode) };
}

/** What the fold knows of the transcript a turn's references are looked up in. */
export type TranscriptPlace = {
  /** The transcript file as the fold reads it; null when there is none to read. */
  readonly path: string | null;
  /** The fold read a transcript: no file means its references cannot be found there, not that it is still to come. */
  readonly read: boolean;
};

/** `missing`: the references not found that may still be filled in (not `final`), as `key` or `key/type`. */
type ResolvedTurn = { readonly turn: TranscriptTurn; readonly missing: readonly string[] };

/** The transcript's items of the turns a journal turn covers, by identity key (`message:` keys also by type). */
class RecordIndex {
  private readonly calls = new Map<string, TranscriptItem>();
  private readonly words = new Map<string, TranscriptItem[]>();

  constructor(parts: readonly TranscriptTurn[]) {
    for (const part of parts) this.learn(part.items);
  }

  private learn(items: readonly TranscriptItem[]): void {
    for (const item of items) {
      if (item.kind === 'tool-group') { this.learn(item.children as TranscriptItem[]); continue; }
      const call = (item as { toolCallId?: unknown }).toolCallId;
      if (typeof call === 'string') this.calls.set(item.kind === 'background-command-done-tool-call' ? `done:${call}` : `tool:${call}`, item);
      if (item.kind === 'compaction' && item.compactionId) this.calls.set(`compaction:${item.compactionId}`, item);
      const own = ownMessageId(item);
      if (own) {
        const key = `message:${own}/${item.kind === 'thinking' ? 'thinking' : 'text'}`;
        const list = this.words.get(key);
        if (list) list.push(item); else this.words.set(key, [item]);
      }
    }
  }

  item(ref: JournalRef): TranscriptItem | undefined {
    return this.calls.get(ref.r);
  }

  /** A message's items of one type, in the transcript's order. */
  message(ref: JournalRef): readonly TranscriptItem[] {
    return this.words.get(`${ref.r}/${ref.t ?? 'text'}`) ?? [];
  }
}

/**
 * A journal turn drawn from the transcript's turns it covers (`parts`): each reference becomes the transcript's item,
 * under the id and place the journal drew it with. One the transcript does not hold (or holds fewer words of than were
 * drawn) is `missing`; it is drawn as a line saying so (`missingLine`) once that is settled (`settled`: the session went
 * on past the turn, or the reference is `final`), and left out while the transcript may still be catching up.
 */
export function resolveJournalTurn(turn: TranscriptTurn, parts: readonly TranscriptTurn[], settled: boolean, place: TranscriptPlace): ResolvedTurn {
  const index = new RecordIndex(parts);
  const missing: string[] = [];
  const resolve = (items: readonly TranscriptItem[]): TranscriptItem[] => items.flatMap((item): TranscriptItem[] => {
    const ref = refOf(item);
    const children = item.kind === 'tool-group' ? resolve(item.children as TranscriptItem[]) : undefined;
    if (!ref) return [children ? { ...item, children } as TranscriptItem : item];
    const { [REF_META]: _ref, ...meta } = (item as { _meta?: Record<string, unknown> })._meta ?? {};
    const { _meta: _marked, ...own } = item as TranscriptItem & { _meta?: unknown };
    const shell = { ...own, ...(Object.keys(meta).length ? { _meta: meta } : {}) } as TranscriptItem;
    if (children) {
      // A group stands for its calls; it goes when none of them is drawn.
      return children.length ? [{ ...shell, children } as TranscriptItem] : [];
    }
    const found = ref.r.startsWith('message:') ? messageOf(shell, ref, index.message(ref)) : callOf(shell, index.item(ref));
    if (found && !found.short) return [found.item];
    const name = ref.t ? `${ref.r}/${ref.t}` : ref.r;
    if (!ref.final && !missing.includes(name)) missing.push(name);
    if (!settled && !ref.final) return [];
    const line = missingLine(shell, ref, place, found?.short ? { had: found.had!, drawn: ref.len! } : undefined);
    return found ? [found.item, line] : [line];
  });
  const items = resolve(turn.items);
  return { turn: { ...turn, items }, missing };
}

/** The transcript's item for a reference; `short`: it holds fewer of a message's words (`had`) than were drawn (`len`). */
type Found = { item: TranscriptItem; short?: true; had?: number };

/** A call as the transcript holds it, under the id, place and title the journal drew it with. */
function callOf(shell: TranscriptItem, found: TranscriptItem | undefined): Found | undefined {
  const title = (shell as { title?: unknown }).title;
  return found ? { item: { ...found, id: shell.id, seq: shell.seq, ...(typeof title === 'string' ? { title } : {}) } as TranscriptItem } : undefined;
}

function textOf(item: TranscriptItem): string {
  return item.kind === 'message' || item.kind === 'thinking' ? item.text : '';
}

/**
 * A message's words of one type, joined in the transcript's order, cut where the journal cut them. The transcript may
 * write one message as several items; the runtime as one or several: only the joined words are compared.
 */
function messageOf(shell: TranscriptItem, ref: JournalRef, found: readonly TranscriptItem[]): Found | undefined {
  if (found.length === 0) return undefined;
  const first = found[0]!;
  const whole = found.map(textOf).join('');
  const text = whole.slice(ref.from ?? 0, ref.to ?? whole.length);
  const cut = text !== whole || found.length > 1;
  const blocks = (first as { content?: readonly { type: string }[] }).content;
  const item = {
    // As drawn (its id, place, time, status): only its words are the transcript's.
    ...first,
    ...unshown(shell),
    ...(cut ? { text, ...(blocks ? { content: [{ type: 'text' as const, text }] } : {}) } : {}),
  } as TranscriptItem;
  return whole.length < (ref.len ?? 0) ? { item, short: true, had: whole.length } : { item };
}

const TRANSCRIPT_MISSING_CODE = 'transcript-entry-missing';

/**
 * What the fold saw, said as seen (owner 12-17: a line names no cause, only what was looked for and not found): no
 * transcript file; the file without this item; or the item with fewer words than were drawn.
 */
function missingLine(shell: TranscriptItem, ref: JournalRef, place: TranscriptPlace, short?: { had: number; drawn: number }): TranscriptSessionNotice {
  const path = place.path ?? '';
  const detail = !place.read
    ? `transcript file not found: ${path}`
    : short
      ? `transcript file ${path}: ${ref.r} has ${short.had} characters, ${short.drawn} were drawn`
      : `transcript file ${path}: ${ref.r} not found`;
  return {
    kind: 'session-notice',
    id: `${shell.id}:session-notice:${TRANSCRIPT_MISSING_CODE}`,
    seq: shell.seq,
    code: TRANSCRIPT_MISSING_CODE,
    detail,
    // No file: there is no key to look for in it.
    ...(place.read ? { effectiveValue: ref.r } : {}),
    ...(place.path !== null ? { requestedValue: place.path } : {}),
    ...(short ? { title: `${short.had}/${short.drawn}` } : {}),
  } as TranscriptSessionNotice;
}
