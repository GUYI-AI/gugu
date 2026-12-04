import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import { STORED_PICTURE_SIZES, type StoredPictureSize, upgradeStoredTurnFiles } from '@gugu/core/shared/ui/fileLinkLines';
import { HOST_PROMPT_HASH, indexNativePrompts, indexPromptTurns, ownMessageId, recordedPromptDigest, sameHostPrompt, type HostPrompt, type PromptTurn } from '../acp/native-prompt';

/** The host's own receipts of what a person sent (`native-prompt-receipts`), by digest: undefined = none kept. */
export type HostPromptReceipts = (digest: string) => HostPrompt | null | undefined;

/** The host's links from a prompt to the turn it was sent in (`native-prompt-receipts`): by receipt, and by the agent's id. */
export type PromptTurnReceipts = { byReceipt(digest: string): PromptTurn[]; byNativeId(nativeId: string): PromptTurn | undefined };

/** Why a record's turn kept the record's own name: no prompt opened it, no turn was kept for its prompt, or several were. */
export type TurnNameMiss = 'not-a-prompt' | 'no-receipt' | 'ambiguous';
/** How a running turn gave way to the record's copy of it: under the runtime's name (`kept`), or why not. */
export type TurnHandover = 'kept' | TurnNameMiss;

type RestoredTurn = { version: number; complete: boolean; turn: TranscriptTurn };

/**
 * A person's prompt as they sent it, in place of the native prompt an agent's record holds for it.
 *
 * The host sends a person's words with lines of its own (where an attached file is, how to send it again) and the
 * agent records them as one prompt; only the host knows which were whose. Each prompt it sends carries the receipt of
 * the native text (`nativePromptMeta`), and the host keeps what the person sent under it: in the runtime's turn while it
 * runs, then in `receipts`. A record's user message with a receipt reads as what was sent: the person's words, the
 * files they attached linked in them. Every recorded user message carries its receipt, so a
 * record's copy of a turn is the same turn as the runtime's (`identityKeys`) even when the person wrote nothing.
 */
export class HostPrompts {
  private readonly known = new Map<string, HostPrompt | null>();
  private readonly missed = new Set<string>();
  private version = 0;
  private restored = new WeakMap<TranscriptTurn, RestoredTurn>();
  /** The runtime's links, before the host's copy of them can be read (`learn`). */
  private readonly linksByReceipt = new Map<string, PromptTurn[]>();
  private readonly linksByNative = new Map<string, PromptTurn>();
  /** Message ids the host's copy has no turn for (`byNative`). */
  private readonly unnamed = new Set<string>();
  private readonly misses = new Map<string, TurnNameMiss>();
  private readonly joinedCache = new WeakMap<TranscriptTurn, { parts: TranscriptTurn[]; turn: TranscriptTurn }>();

  constructor(private readonly receipts?: HostPromptReceipts, private readonly turns?: PromptTurnReceipts,
    private readonly display?: {
      nativeItems: ReadonlySet<string>;
      publishedTurns: ReadonlySet<string>;
      replayNames?: ReadonlyMap<string, PromptTurn>;
    }) {}

  /** Why the record's turn `turnId` kept the record's name, as `restore` last found; undefined = it took the runtime's. */
  missOf(turnId: string): TurnNameMiss | undefined {
    return this.misses.get(turnId);
  }

  /** The runtime's turn: what the person sent with each of its prompts, before any receipt is kept. */
  learn(turn: TranscriptTurn | null): void {
    if (!turn) return;
    for (const [digest, prompt] of indexNativePrompts(turn.items)) {
      if (this.known.has(digest) && sameHostPrompt(this.known.get(digest), prompt)) continue;
      this.known.set(digest, this.known.has(digest) ? null : prompt);
      this.missed.delete(digest);
      this.version += 1;
    }
    for (const { digest, native, link } of indexPromptTurns(turn)) {
      if (digest !== undefined) {
        const links = this.linksByReceipt.get(digest) ?? [];
        if (!links.some(one => one.turn === link.turn && one.opened === link.opened)) { this.linksByReceipt.set(digest, [...links, link]); this.version += 1; }
      }
      if (native && !this.linksByNative.has(native)) { this.linksByNative.set(native, link); this.version += 1; }
    }
  }

  /** The producer keeps the visible, running and held turns here. Older receipts can be read from storage again. */
  retain(turns: readonly TranscriptTurn[]): void {
    const ids = new Set<string>();
    const digests = new Set<string>();
    const natives = new Set<string>();
    const restored = new WeakMap<TranscriptTurn, RestoredTurn>();
    for (const turn of turns) {
      const cached = this.restored.get(turn);
      const shown = cached?.turn ?? turn;
      if (cached) restored.set(turn, cached);
      ids.add(turn.id);
      ids.add(shown.id);
      for (const item of shown.items) {
        const native = ownMessageId(item);
        if (native !== undefined) natives.add(native);
        if (item.kind === 'message' && item.role === 'user') {
          const digest = item._meta?.[HOST_PROMPT_HASH];
          digests.add(typeof digest === 'string' ? digest : recordedPromptDigest(item));
        }
      }
    }
    this.restored = restored;
    pruneKeys(this.known, digests);
    pruneKeys(this.missed, digests);
    pruneKeys(this.unnamed, natives);
    pruneKeys(this.misses, ids);
    for (const [digest, links] of this.linksByReceipt) {
      // Repeated text does not keep every old runtime turn with the same digest alive.
      const keep = digests.has(digest) ? links.filter(link => ids.has(link.turn)) : [];
      if (!keep.length) this.linksByReceipt.delete(digest);
      else if (keep.length !== links.length) this.linksByReceipt.set(digest, keep);
    }
    for (const [native, link] of this.linksByNative) {
      if (!natives.has(native) || !ids.has(link.turn)) this.linksByNative.delete(native);
    }
  }

  /**
   * A record's turns with their user messages as sent, each named as the runtime named it (`@@@turn-identity`): the
   * turn that held a message the agent numbered in it (`nameOf`), else the one turn its opening prompt's receipt was
   * opened with. A turn the record opened with a prompt sent into a running turn
   * is that turn, and goes into it. A turn that does not change is the same object.
   */
  restore(turns: readonly TranscriptTurn[], projected?: (source: TranscriptTurn, shown: TranscriptTurn) => void): TranscriptTurn[] {
    const named = turns.map((turn) => {
      const cached = this.restored.get(turn);
      if (cached && (cached.complete || cached.version === this.version)) return cached.turn;
      let complete = true;
      const items = turn.items.map((item) => {
        const one = this.restoreItem(item);
        if (one.unknown) complete = false;
        return one.item;
      });
      const restored = items.every((item, index) => item === turn.items[index]) ? turn : { ...turn, items };
      if (this.display?.publishedTurns.has(turn.id)) {
        this.restored.set(turn, { version: this.version, complete, turn: restored });
        return restored;
      }
      const replay = this.display?.replayNames;
      const name = replay?.get(turn.id);
      const found = name ? { link: name } : replay ? { miss: 'no-receipt' as const } : this.nameOf(restored);
      // A turn not named yet can still be: by a receipt kept later, or by an id the agent gives at the end of the turn.
      if ('miss' in found && found.miss !== 'not-a-prompt') complete = false;
      const next = 'link' in found ? renamed(restored, found.link) : restored;
      if ('miss' in found) this.misses.set(next.id, found.miss);
      else this.misses.delete(next.id);
      this.restored.set(turn, { version: this.version, complete, turn: next });
      return next;
    });
    if (projected) turns.forEach((turn, at) => projected(turn, named[at]!));
    return this.joined(named);
  }

  /** `joinedTurns`, the same object for the same parts. */
  private joined(turns: TranscriptTurn[]): TranscriptTurn[] {
    const out: TranscriptTurn[] = [];
    for (let start = 0; start < turns.length;) {
      let end = start + 1;
      while (end < turns.length && turns[end]!.id === turns[start]!.id) end += 1;
      const parts = turns.slice(start, end);
      if (parts.length === 1) out.push(parts[0]!);
      else {
        const cached = this.joinedCache.get(parts[0]!);
        if (cached && cached.parts.length === parts.length && cached.parts.every((part, index) => part === parts[index])) out.push(cached.turn);
        else { const turn = joinedTurn(parts); this.joinedCache.set(parts[0]!, { parts, turn }); out.push(turn); }
      }
      start = end;
    }
    return out;
  }

  /**
   * The runtime's name for a record's turn: the turn holding a message the agent numbered in it, the person's opening
   * prompt first, then the agent's own messages; else the receipt of the opening prompt when exactly one turn was
   * opened with those words. The words alone cannot tell the same prompt sent twice apart; the agent's ids can.
   */
  private nameOf(turn: TranscriptTurn): { link: PromptTurn } | { miss: TurnNameMiss } {
    const opening = turn.items.find((item): item is Extract<TranscriptItem, { kind: 'message' }> => item.kind === 'message' && item.role === 'user');
    const owned = opening ? [opening, ...turn.items.filter(item => item !== opening)] : turn.items;
    for (const item of owned) {
      const native = ownMessageId(item);
      const link = native === undefined ? undefined : this.byNative(native);
      if (link) return { link };
    }
    if (!opening) return { miss: 'not-a-prompt' };
    const digest = opening._meta?.[HOST_PROMPT_HASH];
    if (typeof digest !== 'string') return { miss: 'no-receipt' };
    const links = [...(this.linksByReceipt.get(digest) ?? []), ...(this.turns?.byReceipt(digest) ?? [])]
      .filter((one, index, all) => all.findIndex(other => other.turn === one.turn && other.opened === one.opened) === index);
    if (links.length === 0) return { miss: 'no-receipt' };
    if (links.length > 1) return { miss: 'ambiguous' };
    return { link: links[0]! };
  }

  /**
   * The turn the agent's message `native` was in. A miss in the host's copy is remembered: every message of every
   * unnamed record turn is looked up on each change, and the host keeps a link only for a turn the runtime ran, which
   * `learn` has seen first.
   */
  private byNative(native: string): PromptTurn | undefined {
    const learned = this.linksByNative.get(native);
    if (learned || this.unnamed.has(native)) return learned;
    const kept = this.turns?.byNativeId(native);
    if (!kept) this.unnamed.add(native);
    return kept;
  }

  private restoreItem(item: TranscriptItem): { item: TranscriptItem; unknown: boolean } {
    if (item.kind !== 'message' || item.role !== 'user') return { item, unknown: false };
    const keptDigest = item._meta?.[HOST_PROMPT_HASH];
    if (typeof keptDigest === 'string' && !this.display?.nativeItems.has(item.id)) return { item, unknown: false };
    const digest = typeof keptDigest === 'string' ? keptDigest : recordedPromptDigest(item);
    const sent = this.lookup(digest);
    const marked = typeof keptDigest === 'string' ? item : { ...item, _meta: { ...item._meta, [HOST_PROMPT_HASH]: digest } };
    return { item: sent ? restoreNativePrompt(marked, sent) : marked, unknown: sent === undefined };
  }

  private lookup(digest: string): HostPrompt | null | undefined {
    if (this.known.has(digest)) return this.known.get(digest);
    if (this.missed.has(digest) || !this.receipts) return undefined;
    const kept = this.receipts(digest);
    if (kept === undefined) this.missed.add(digest);
    else this.known.set(digest, kept);
    return kept;
  }
}

export function restoreNativePrompt(item: Extract<TranscriptItem, { kind: 'message' }>, sent: HostPrompt): TranscriptItem {
  const { annotations: _annotations, ...rest } = item;
  // A receipt kept before files were linked in the words lists them beside the words: read as one written today.
  const sizes = new Map<string, StoredPictureSize>();
  const restored = upgradeStoredTurnFiles({ ...rest, text: sent.text, ...('files' in sent ? { files: sent.files } : {}) },
    (id, size) => sizes.set(id, size));
  return { ...restored, ...(sizes.size ? { _meta: { ...restored._meta, [STORED_PICTURE_SIZES]: Object.fromEntries(sizes) } } : {}), content: [{ type: 'text', text: restored.text }],
    ...(sent.annotations?.length ? { annotations: sent.annotations } : {}) };
}

function pruneKeys(cache: Map<string, unknown> | Set<string>, keep: ReadonlySet<string>): void {
  for (const key of cache.keys()) if (!keep.has(key)) cache.delete(key);
}

/** `turn` under the name `link` gives it: its id, and every id in it that its old id prefixed. */
function renamed(turn: TranscriptTurn, link: PromptTurn): TranscriptTurn {
  if (turn.id === link.turn) return turn.referenceId === link.referenceId ? turn : { ...turn, referenceId: link.referenceId };
  const from = `${turn.id}:`;
  const to = `${link.turn}:`;
  const rename = (value: unknown): unknown => {
    if (typeof value === 'string') return value.startsWith(from) ? to + value.slice(from.length) : value;
    if (Array.isArray(value)) return value.map(rename);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, rename(one)]));
    return value;
  };
  return { ...turn, id: link.turn, referenceId: link.referenceId, items: turn.items.map(item => rename(item) as TranscriptItem) };
}

/**
 * Turns that are one turn by name, next to each other, as one: a record that opens a turn for each prompt holds a
 * prompt sent into a running turn as a turn of its own, and the runtime had it in the turn it ran (`opened: false`).
 * The first one's start and place, the last one's end.
 */
function joinedTurn(parts: readonly TranscriptTurn[]): TranscriptTurn {
  const first = parts[0]!;
  const last = parts.at(-1)!;
  const { startedAt: _later, seq: _seq, items: _items, ...end } = last;
  return { ...first, ...end, ...(first.startedAt !== undefined ? { startedAt: first.startedAt } : {}), seq: first.seq, items: parts.flatMap(part => part.items) };
}
