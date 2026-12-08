import { deliverySourceIds, matchesDeliveryIdentity } from '@gugu/core/local/agent/deliveryIdentity';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { TimelineInsert } from './contract';

/**
 * An insert: a message from another source than the agent (the person's, a delivery), from the moment its host has it.
 *
 * Where it is drawn is decided once, when it arrives: after everything its running turn had drawn by then
 * (`placeInsert`). The agent's output up to there stays above it; what an agent message grows by afterwards is a message
 * of its own below it. When the agent later reads it, its harness writes it into the turn too (the echo): that is the
 * same element, so it is not drawn a second time. The echo is used as the element only when it sits where the insert
 * stands (nothing was drawn between them); anywhere else the insert keeps its place and the echo is left out.
 */

/** An insert and where it went: in `turn` after its item `after` (null: before any), when that item's text was `chars` long. */
export type PlacedInsert = { insert: TimelineInsert; turn: string; after: string | null; chars: number | null };

type Message = Extract<TranscriptItem, { kind: 'message' }>;

function leaves(items: readonly TranscriptItem[]): TranscriptItem[] {
  return items.flatMap((item) => (item.kind === 'tool-group' ? leaves(item.children as TranscriptItem[]) : [item]));
}

/** Where an insert arriving now goes in `turn`: after the last thing it has drawn. */
export function placeInsert(insert: TimelineInsert, turn: TranscriptTurn): PlacedInsert {
  const last = leaves(turn.items).at(-1);
  const grows = last && (last.kind === 'thinking' || (last.kind === 'message' && last.role === 'assistant'));
  return { insert, turn: turn.id, after: last?.id ?? null, chars: grows ? last.text.length : null };
}

/** The message `insert` is, as its harness wrote it into a turn. */
export function echoOf(insert: TimelineInsert, items: readonly TranscriptItem[]): Message | undefined {
  return items.find((item): item is Message => item.kind === 'message' && item.role === 'user' && matchesDeliveryIdentity(insert, {
    id: item.id, text: item.text, clientMessageId: typeof item._meta?.guguClientMessageId === 'string' ? item._meta.guguClientMessageId : null }));
}

/**
 * Whether the record's `turn` is only more of `drawn`: the messages that open it are all messages `drawn` already shows
 * below its own opening one. A harness that gets a message while it is writing takes it as the prompt of a turn of its
 * own in its record; its runtime goes on in the turn it was in, where the host placed the message and drew what
 * followed. The record's turn is then that same stretch written again, and is not a turn to draw.
 */
export function continues(turn: TranscriptTurn, drawn: TranscriptTurn): boolean {
  const user = (item: TranscriptItem): item is Message => item.kind === 'message' && item.role === 'user';
  const end = turn.items.findIndex((item) => !user(item));
  const opening = (end < 0 ? turn.items : turn.items.slice(0, end)).filter(user);
  const placed = leaves(drawn.items).filter(user).slice(1);
  if (opening.length === 0 || placed.length === 0) return false;
  const shown = new Set(placed.flatMap((item) => deliverySourceIds(item.text)));
  return opening.every((message) => {
    const wrote = { id: message.id, text: message.text,
      clientMessageId: typeof message._meta?.guguClientMessageId === 'string' ? message._meta.guguClientMessageId : null };
    // One written message can carry several deliveries: each of them must have been drawn.
    return placed.some((item) => matchesDeliveryIdentity(item, wrote)) && deliverySourceIds(message.text).every((id) => shown.has(id));
  });
}

export function insertItem({ id, text, sentAt, annotations }: TimelineInsert): Message {
  return { kind: 'message', id, seq: 0, role: 'user', text, _meta: { guguClientMessageId: id },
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
  const echoes = new Map(drawn.flatMap((insert) => { const echo = echoOf(insert, items); return echo ? [[insert.id, echo] as const] : []; }));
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
    // Right where its insert stands, alone: the echo is the element. An insert of another turn stands elsewhere.
    if (own >= 0 && at === own + 1 && !shared(echo)) items.splice(own, 1);
    else items.splice(at, 1);
  }
  return { ...turn, items };
}

/** An insert that arrived while no turn ran, as a turn of its own (the page's own copy of a message on its way has this id too). */
export function insertTurn(insert: TimelineInsert): TranscriptTurn {
  return { id: `pending:${insert.id}:turn`, seq: 0, initiator: readDeliveryEnvelope(insert.text) ? 'agent' : 'user',
    ...(insert.sentAt !== undefined ? { startedAt: insert.sentAt } : {}), items: [insertItem(insert)] };
}

/** An insert its host knows of, and where it stands: in a turn (`place`), or, with none, as a turn of its own. */
export type HeldInsert = { insert: TimelineInsert; place: PlacedInsert | null };

/**
 * Where each insert of one session stands, decided once: when its host first holds it (`hold`), against the turn that
 * runs then. Kept by the host itself, not by a timeline, which exists only while somebody reads the session.
 */
export class InsertPlaces {
  private known = new Map<string, HeldInsert & { held: boolean }>();

  /** Told every insert the host holds now, and the turn that runs: a new one gets its place. True when anything changed. */
  hold(inserts: readonly TimelineInsert[], running: TranscriptTurn | null): boolean {
    let changed = false;
    for (const [id, entry] of this.known) {
      const told = inserts.find((insert) => insert.id === id);
      if (entry.held === !!told && (!told || told.undelivered === entry.insert.undelivered)) continue;
      changed = true;
      // Let go of undelivered: it was discarded. Let go of otherwise: the agent took it, and it stays where it stands.
      if (!told && entry.insert.undelivered) this.known.delete(id);
      else this.known.set(id, { ...entry, held: !!told, insert: told ?? entry.insert });
    }
    for (const insert of inserts) {
      if (this.known.has(insert.id)) continue;
      // One first seen already undelivered was not sent into the turn that runs now: it stands on its own.
      this.known.set(insert.id, { insert, place: running && !insert.undelivered ? placeInsert(insert, running) : null, held: true });
      changed = true;
    }
    return changed;
  }

  /**
   * A turn ended. An insert that stood on its own and the host let go of is over: this turn took it. One that stands
   * in a turn is kept: its turn can be committed again later (a late tail, a background command that ends), and is
   * then written as drawn again, and its harness may open a later turn with a copy of it.
   */
  ended(): void {
    for (const [id, entry] of this.known) if (!entry.held && entry.place === null) this.known.delete(id);
  }

  list(): HeldInsert[] {
    return [...this.known.values()].map(({ insert, place }) => ({ insert, place }));
  }
}

/** `turn` as drawn among `inserts`: those that stand in it placed, and no second copy of any that stands in a turn. */
export function drawnWith(turn: TranscriptTurn, inserts: readonly HeldInsert[], lost?: (insert: TimelineInsert) => void): TranscriptTurn {
  return withInserts(turn, inserts.flatMap((one) => (one.place?.turn === turn.id ? [one.place] : [])),
    inserts.flatMap((one) => (one.place ? [one.insert] : [])), lost);
}
