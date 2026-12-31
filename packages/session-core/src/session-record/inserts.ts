import { deliveryIdentityIndex, deliveryInputIndex, matchesDeliveryIdentity, type DeliveryIdentityIndex } from '@gugu/core/local/agent/deliveryIdentity';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import { DELIVERY_META, undelivered, type TimelineInsert } from './contract';

/**
 * An insert: a message from another source than the agent (the person's, a delivery), from the moment its host has it.
 *
 * Where it is drawn is decided once, when it arrives: after everything its running turn had drawn by then
 * (`placeInsert`). The agent's output up to there stays above it; what an agent message grows by afterwards is a message
 * of its own below it. When the agent later reads it, its harness writes it into the turn too (the echo): that is the
 * same element, so it is not drawn a second time. The echo is used as the element only when it sits where the insert
 * stands (nothing was drawn between them); anywhere else the insert keeps its place and the echo is left out.
 */

/** An insert and where it went: in `turn` after its item `after` (null: before any), when that item's text was `chars` long.
 * `opening`: it stood on its own until `turn` opened, and that turn still runs (`placeWaiting`). */
export type PlacedInsert = { insert: TimelineInsert; turn: string; after: string | null; chars: number | null; opening?: true };

type Message = Extract<TranscriptItem, { kind: 'message' }>;

function leaves(items: readonly TranscriptItem[]): TranscriptItem[] {
  return items.flatMap((item) => (item.kind === 'tool-group' ? leaves(item.children as TranscriptItem[]) : [item]));
}

/**
 * Where an insert arriving now goes in `turn`: after the last thing it has drawn. `placed`: the inserts that have a
 * place already. The harness's copy of one of them is not a thing drawn (the insert is, where it stands): an insert
 * never stands after such a copy, which its harness may write anywhere later than the words that came since.
 */
export function placeInsert(insert: TimelineInsert, turn: TranscriptTurn, placed: readonly TimelineInsert[] = []): PlacedInsert {
  const last = leaves(turn.items).findLast((item) => !placed.some((one) => isEcho(one, item)));
  const grows = last && (last.kind === 'thinking' || (last.kind === 'message' && last.role === 'assistant'));
  return { insert, turn: turn.id, after: last?.id ?? null, chars: grows ? last.text.length : null };
}

/**
 * @@@opened-over-waiting - `inserts` with a place in `turn`, which runs now, for each that stood on its own when an earlier
 * message opened it (several sent while the session started): right after that message, so what is sent or drawn later goes
 * below. A prompt's turn starts at its send (`startedAt`), so one sent later was not what opened it. The host keeps that
 * place (`InsertPlaces.opened`); a timeline that has the turn first works out the same one. The same list when none has one.
 */
export function placeWaiting(turn: TranscriptTurn, inserts: readonly HeldInsert[]): readonly HeldInsert[] {
  const waiting = inserts.filter(({ insert, place }) => !place && !undelivered(insert) && insert.sentAt !== undefined
    && insert.sentAt > (turn.startedAt ?? Infinity) && !echoOf(insert, turn.items));
  if (waiting.length === 0) return inserts;
  const placed = inserts.flatMap((one) => (one.place ? [one.insert] : []));
  const said = turn.items.findLast((item) => item.kind === 'message' && item.role === 'user' && !placed.some((one) => isEcho(one, item)));
  return inserts.map((one) => waiting.includes(one)
    ? { insert: one.insert, place: { insert: one.insert, turn: turn.id, after: said?.id ?? null, chars: null, opening: true } } : one);
}

/** `turn` shows the message it runs for. Not yet: no message at all, or an Agent card's command, whose own turn goes before the card's. */
function showsOpener(turn: TranscriptTurn): boolean {
  const first = turn.items.find((item) => item.kind === 'message' && item.role === 'user') as Message | undefined;
  return first !== undefined && !clientMessageIdOf(first)?.endsWith(':command');
}

/** The message `insert` is, as its harness wrote it into a turn. */
export function echoOf(insert: TimelineInsert, items: readonly TranscriptItem[]): Message | undefined {
  let index = echoIndexes.get(items);
  if (!index) echoIndexes.set(items, index = deliveryIdentityIndex(items.flatMap((item) => (item.kind === 'message' && item.role === 'user'
    ? [{ id: item.id, text: item.text, clientMessageId: clientMessageIdOf(item), item }] : []))));
  return index.first(insert)?.item;
}

// The same items are asked about for every insert, and again on every read while they stay the same (@@@identity-index).
const echoIndexes = new WeakMap<readonly TranscriptItem[], DeliveryIdentityIndex<{ id: string; text: string; clientMessageId: string | null; item: Message }>>();

function isEcho(insert: TimelineInsert, item: TranscriptItem): item is Message {
  return item.kind === 'message' && item.role === 'user' && matchesDeliveryIdentity(insert, { id: item.id, text: item.text, clientMessageId: clientMessageIdOf(item) });
}

export function clientMessageIdOf(item: Message): string | null {
  return typeof item._meta?.guguClientMessageId === 'string' ? item._meta.guguClientMessageId : null;
}

export function insertItem({ id, text, sentAt, annotations, delivery }: TimelineInsert): Message {
  return { kind: 'message', id, seq: 0, role: 'user', text, _meta: { guguClientMessageId: id, [DELIVERY_META]: delivery },
    ...(sentAt !== undefined ? { at: sentAt } : {}), ...(annotations?.length ? { annotations: [...annotations] } : {}) };
}

/** `item` as it stood when it was `chars` long, and what it grew by since: a message of its own, named after `insert`. */
function cutAt(item: TranscriptItem, chars: number | null, insert: string): [TranscriptItem, TranscriptItem | null] {
  if (chars === null || (item.kind !== 'message' && item.kind !== 'thinking') || item.text.length <= chars) return [item, null];
  // Only words are cut: a message with other blocks stays whole.
  if (item.content?.some((block) => block.type !== 'text')) return [item, null];
  const part = (text: string) => ({ text, ...(item.content ? { content: [{ type: 'text' as const, text }] } : {}) });
  return [{ ...item, ...part(item.text.slice(0, chars)) } as TranscriptItem,
    { ...item, id: `${item.id}~${insert}`, ...part(item.text.slice(chars)) } as TranscriptItem];
}

/**
 * `items` with `rows` after the item `anchor`, a tool group it lies in split around them (both halves keep every child).
 * Null when `anchor` is not among them.
 */
function after(items: readonly TranscriptItem[], anchor: string, chars: number | null, key: string, rows: readonly TranscriptItem[]): TranscriptItem[] | null {
  for (const [index, item] of items.entries()) {
    if (item.id === anchor) {
      const [kept, rest] = cutAt(item, chars, key);
      return [...items.slice(0, index), kept, ...rows, ...(rest ? [rest] : []), ...items.slice(index + 1)];
    }
    if (item.kind !== 'tool-group') continue;
    const children = item.children as TranscriptItem[];
    // Split at the group's own child that is, or holds, the anchor.
    const split = children.findIndex((child) => leaves([child]).some((leaf) => leaf.id === anchor)) + 1;
    if (split === 0) continue;
    const below = children.slice(split);
    return [...items.slice(0, index), { ...item, children: children.slice(0, split) } as TranscriptItem, ...rows,
      ...(below.length ? [{ ...item, id: `${item.id}@${key}`, children: below } as TranscriptItem] : []), ...items.slice(index + 1)];
  }
  return null;
}

/**
 * `turn` as drawn with the inserts placed in it, oldest first. `drawn`: every insert drawn somewhere on the timeline
 * (here or in another turn): the echo of one is left out, unless it stands right where its insert does, and then the
 * echo is the element. `lost` is told of an insert whose anchor the turn no longer has (it goes to the end).
 */
export function withInserts(turn: TranscriptTurn, placed: readonly PlacedInsert[], drawn: readonly TimelineInsert[],
  lost?: (insert: TimelineInsert) => void): TranscriptTurn {
  if (placed.length === 0 && drawn.length === 0) return turn;
  let items: TranscriptItem[] = [...turn.items];
  const echoes = echoesIn(turn.items, drawn);
  // An echo of several inserts at once (a harness that takes what waited as one message) stands for none of them alone.
  const shared = (echo: Message) => [...echoes.values()].filter((one) => one === echo).length > 1;
  // Later arrivals at the same anchor go below earlier ones: place them last to first.
  for (const one of [...placed].reverse()) {
    const row = insertItem(one.insert);
    const next = one.after === null ? [row, ...items] : after(items, one.after, one.chars, one.insert.id, [row]);
    if (!next) lost?.(one.insert);
    items = next ?? [...items, row];
    // An item's seq never runs backwards within its turn: the insert carries that of the item it stands after.
    const at = items.indexOf(row);
    items[at] = { ...row, seq: items[at - 1]?.seq ?? 0 };
  }
  for (const [id, echo] of echoes) {
    const at = items.indexOf(echo);
    const own = items.findIndex((item) => item.id === id && item !== echo);
    if (at < 0) continue;
    // Right where its insert stands, alone: the echo is the element, and carries where the insert's delivery stands
    // (an agent's delivery stays a card while held, not folded). An insert of another turn stands elsewhere.
    if (own >= 0 && at === own + 1 && !shared(echo)) {
      const { delivery } = drawn.find((one) => one.id === id)!;
      items.splice(own, 2, { ...echo, _meta: { ...echo._meta, [DELIVERY_META]: delivery } });
    } else items.splice(at, 1);
  }
  return { ...turn, items };
}

/**
 * Each of `drawn` that has an echo among `items` (`echoOf`), with it, in the order of `drawn`: looked up from the
 * messages of `items`, so a turn costs its own messages, not every insert the session was ever sent (@@@identity-index).
 */
export function echoesIn(items: readonly TranscriptItem[], drawn: readonly TimelineInsert[]): Map<string, Message> {
  let index = inputIndexes.get(drawn);
  if (!index) inputIndexes.set(drawn, index = deliveryInputIndex(drawn));
  const found = new Map<number, Message>();
  for (const item of items) {
    if (item.kind !== 'message' || item.role !== 'user') continue;
    for (const one of index.matching({ id: item.id, text: item.text, clientMessageId: clientMessageIdOf(item) })) if (!found.has(one)) found.set(one, item);
  }
  return new Map([...found].sort(([a], [b]) => a - b).map(([one, echo]) => [drawn[one]!.id, echo]));
}

const inputIndexes = new WeakMap<readonly TimelineInsert[], ReturnType<typeof deliveryInputIndex>>();

/** The turn an insert that stands on its own is drawn as. */
export const insertTurnId = (id: string) => `pending:${id}:turn`;

/** The ids of the person's messages in `turn`. */
export function saidIn(turn: TranscriptTurn): string[] {
  return turn.items.flatMap((item) => item.kind === 'message' && item.role === 'user' ? [item.id] : []);
}

/**
 * `turns` without a message's own turn (`insertTurn`) where another of them holds that message, or `ranElsewhere` names
 * it: the turn it went into, wherever that is. One message, drawn once, where it ran.
 */
export function withoutRanInserts(turns: readonly TranscriptTurn[], ranElsewhere: readonly string[] = []): TranscriptTurn[] {
  const own = (turn: TranscriptTurn) => {
    const only = turn.items.length === 1 ? turn.items[0]! : null;
    return only?.kind === 'message' && turn.id === insertTurnId(only.id) ? only.id : null;
  };
  const ran = new Set([...ranElsewhere, ...turns.flatMap((turn) => own(turn) !== null ? [] : saidIn(turn))]);
  return turns.filter((turn) => { const id = own(turn); return id === null || !ran.has(id); });
}

/**
 * `turn` as the journal keeps it: without its messages' deliveries (`DELIVERY_META`). A delivery is where a message stood
 * when it was drawn; read back later it would say that again, long after. A message in a journaled turn was taken.
 */
export function withoutDeliveries(turn: TranscriptTurn): TranscriptTurn {
  if (!turn.items.some(hasDelivery)) return turn;
  return { ...turn, items: turn.items.map((item) => {
    if (!hasDelivery(item)) return item;
    const { [DELIVERY_META]: _drawn, ...meta } = item._meta!;
    return { ...item, _meta: meta };
  }) };
}

function hasDelivery(item: TranscriptItem): item is Message {
  return item.kind === 'message' && item.role === 'user' && item._meta?.[DELIVERY_META] !== undefined;
}

/** An insert that arrived while no turn ran, as a turn of its own (the page's own copy of a message on its way has this id too). */
export function insertTurn(insert: TimelineInsert): TranscriptTurn {
  return { id: insertTurnId(insert.id), seq: 0, initiator: readDeliveryEnvelope(insert.text) ? 'agent' : 'user',
    ...(insert.sentAt !== undefined ? { startedAt: insert.sentAt } : {}), items: [insertItem(insert)] };
}

/** An insert its host knows of, and where it stands: in a turn (`place`), or, with none, as a turn of its own. */
export type HeldInsert = { insert: TimelineInsert; place: PlacedInsert | null };

function sameInsert(a: TimelineInsert, b: TimelineInsert): boolean {
  return a.text === b.text && a.sending === b.sending && a.inHistory === b.inHistory && JSON.stringify(a.delivery) === JSON.stringify(b.delivery);
}

/** One the agent took: drawn as taken, and no longer on its way. */
function taken({ sending: _gone, ...insert }: TimelineInsert): TimelineInsert {
  return { ...insert, delivery: { state: 'accepted' } };
}

/**
 * Where each insert of one session stands, decided once: when its host first holds it (`hold`), against the turn that
 * runs then; with none, when the next turn opens over it (`opened`) or takes it. Kept by the host itself, not by a timeline, which exists only while somebody reads the session.
 */
export class InsertPlaces {
  private known = new Map<string, HeldInsert & { held: boolean }>();
  /** Those of `known` the host holds now: only they, and the ones it is told of, can change (@@@identity-index). */
  private holding = new Set<string>();
  /** Those of `known` that stand on their own on their way to the agent: only they can be opened over (`opened`). */
  private alone = new Set<string>();
  private listed: readonly HeldInsert[] | null = null;

  /** Told every insert the host holds now, and the turn that runs: a new one gets its place. True when anything changed. */
  hold(inserts: readonly TimelineInsert[], running: TranscriptTurn | null, waiting: readonly string[] = []): boolean {
    let changed = running !== null && this.opened(running);
    const told = new Map<string, TimelineInsert>();
    for (const insert of inserts) if (!told.has(insert.id)) told.set(insert.id, insert);
    for (const id of new Set([...this.holding, ...told.keys(), ...waiting])) {
      const entry = this.known.get(id);
      if (!entry) continue;
      const now = told.get(id);
      if (!now && waiting.includes(id)) {
        this.forget(id);
        changed = true;
        continue;
      }
      if (entry.held === !!now && (!now || sameInsert(now, entry.insert))) continue;
      changed = true;
      // Let go of on its way (`sending`): the agent took it, and it stays where it stands. Let go of otherwise: it was
      // discarded (a queued row's one way out), or settled by hand.
      if (!now && !entry.insert.sending) this.forget(id);
      else {
        const insert = now ?? taken(entry.insert);
        this.keep(id, { insert, held: !!now, place: entry.place && { ...entry.place, insert } });
      }
    }
    for (const insert of inserts) {
      if (this.known.has(insert.id)) continue;
      // One first seen already undelivered was not sent into the turn that runs now: it stands on its own.
      this.keep(insert.id, { insert, place: running && !undelivered(insert)
        ? placeInsert(insert, running, [...this.known.values()].flatMap((one) => (one.place ? [one.insert] : []))) : null, held: true });
      changed = true;
    }
    return changed;
  }

  /** `turn` runs: those that waited on their own when it opened get their place in it (`placeWaiting`). True when any did. */
  opened(turn: TranscriptTurn): boolean {
    if (this.alone.size === 0 || !showsOpener(turn)) return false;
    if (![...this.alone].some((id) => (this.known.get(id)!.insert.sentAt ?? -Infinity) > (turn.startedAt ?? Infinity))) return false;
    const list = this.list();
    const next = placeWaiting(turn, list);
    if (next === list) return false;
    next.forEach((one, at) => { if (one !== list[at]) this.keep(one.insert.id, { ...one, held: this.known.get(one.insert.id)!.held }); });
    return true;
  }

  /**
   * `turn` ended. An insert that stood on its own and the host let go of is over once `turn` shows it: that turn took it.
   * One `turn` does not show waits for the turn that does: the turn that ended may be an earlier one, ended again (a late
   * tail, a background command that ends) before the one that takes it has started. One that stands in a turn is kept:
   * its turn can be committed again later, and is then written as drawn again, and its harness may open a later turn
   * with a copy of it.
   */
  ended(turn: TranscriptTurn): void {
    for (const [id, entry] of this.known) {
      if (!entry.held && entry.place === null && echoOf(entry.insert, turn.items)) this.forget(id);
      else if (entry.place?.opening && entry.place.turn === turn.id) {
        const { opening: _ran, ...place } = entry.place;
        this.keep(id, { ...entry, place });
      }
    }
  }

  /**
   * Those `ended` kept though `turn` started after they were sent: let go of as taken, standing on their own, and `turn`
   * does not show them. A turn that started later may still be another than the one that took it (it is said, never let
   * go of: an identity the turn should carry and does not is a fault to see, not to hide).
   */
  unshownBy(turn: TranscriptTurn): string[] {
    if (turn.startedAt === undefined) return [];
    return [...this.known].flatMap(([id, entry]) => !entry.held && entry.place === null && entry.insert.sentAt !== undefined
      && entry.insert.sentAt < turn.startedAt! && !echoOf(entry.insert, turn.items) ? [id] : []);
  }

  /** Those the host let go of that still stand on their own: no turn has shown them yet, or the one that did was not seen here. */
  lingering(): TimelineInsert[] {
    return [...this.known.values()].flatMap(({ insert, held, place }) => (!held && place === null ? [insert] : []));
  }

  /** The session's history holds these (`SessionTimeline.hear`): one that lingers is drawn there. True when any did. */
  heard(ids: readonly string[]): boolean {
    const over = ids.filter((id) => { const entry = this.known.get(id); return entry !== undefined && !entry.held && entry.place === null; });
    for (const id of over) this.forget(id);
    return over.length > 0;
  }

  /** The same list while nothing changed: what is drawn from it is worked out once for it (`drawnWith`). */
  list(): readonly HeldInsert[] {
    return this.listed ??= [...this.known.values()].map(({ insert, place }) => ({ insert, place }));
  }

  private keep(id: string, entry: HeldInsert & { held: boolean }): void {
    this.known.set(id, entry);
    if (entry.held) this.holding.add(id);
    else this.holding.delete(id);
    if (entry.place === null && !undelivered(entry.insert)) this.alone.add(id);
    else this.alone.delete(id);
    this.listed = null;
  }

  private forget(id: string): void {
    this.known.delete(id);
    this.holding.delete(id);
    this.alone.delete(id);
    this.listed = null;
  }
}

/** `turn` as drawn among `inserts`: those that stand in it placed, and no second copy of any that stands in a turn. */
export function drawnWith(turn: TranscriptTurn, inserts: readonly HeldInsert[], lost?: (insert: TimelineInsert) => void): TranscriptTurn {
  let split = splits.get(inserts);
  if (!split) {
    split = { placed: new Map(), drawn: inserts.flatMap((one) => (one.place ? [one.insert] : [])) };
    for (const { place } of inserts) {
      const list = place && split.placed.get(place.turn);
      if (list) list.push(place);
      else if (place) split.placed.set(place.turn, [place]);
    }
    splits.set(inserts, split);
  }
  return withInserts(turn, split.placed.get(turn.id) ?? [], split.drawn, lost);
}

/** A list of inserts by the turn each stands in, and those that stand in any: the same `drawn` for every turn. */
const splits = new WeakMap<readonly HeldInsert[], { placed: Map<string, PlacedInsert[]>; drawn: TimelineInsert[] }>();
