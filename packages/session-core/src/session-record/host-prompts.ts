import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import { HOST_PROMPT_HASH, indexNativePrompts, indexPromptTurns, recordedPromptDigest, sameHostPrompt, type HostPrompt, type PromptTurn } from '../acp/native-prompt';

/** The host's own receipts of what a person sent (`native-prompt-receipts`), by digest: undefined = none kept. */
export type HostPromptReceipts = (digest: string) => HostPrompt | null | undefined;

/** The host's links from a prompt to the turn it was sent in (`native-prompt-receipts`): by receipt, and by the agent's id. */
export type PromptTurnReceipts = { byReceipt(digest: string): PromptTurn[]; byNativeId(nativeId: string): PromptTurn | undefined };

/** Why a record's turn kept the record's own name: no prompt opened it, no turn was kept for its prompt, or several were. */
export type TurnNameMiss = 'not-a-prompt' | 'no-receipt' | 'ambiguous';

/**
 * A person's prompt as they sent it, in place of the native prompt an agent's record holds for it.
 *
 * The host sends a person's words with lines of its own (where an attached file is, how to send it again) and the
 * agent records them as one prompt; only the host knows which were whose. Each prompt it sends carries the receipt of
 * the native text (`nativePromptMeta`), and the host keeps what the person sent under it: in the runtime's turn while it
 * runs, then in `receipts`. A record's user message with a receipt reads as what was sent: the person's words, the
 * files they attached, and the record's own pictures of them. Every recorded user message carries its receipt, so a
 * record's copy of a turn is the same turn as the runtime's (`identityKeys`) even when the person wrote nothing.
 */
export class HostPrompts {
  private readonly known = new Map<string, HostPrompt | null>();
  private readonly missed = new Set<string>();
  private version = 0;
  private restored = new WeakMap<TranscriptTurn, { version: number; complete: boolean; turn: TranscriptTurn }>();
  /** The runtime's links, before the host's copy of them can be read (`learn`). */
  private readonly linksByReceipt = new Map<string, PromptTurn[]>();
  private readonly linksByNative = new Map<string, PromptTurn>();
  private readonly misses = new Map<string, TurnNameMiss>();
  private readonly joinedCache = new WeakMap<TranscriptTurn, { parts: TranscriptTurn[]; turn: TranscriptTurn }>();

  constructor(private readonly receipts?: HostPromptReceipts, private readonly turns?: PromptTurnReceipts) {}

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
      const links = this.linksByReceipt.get(digest) ?? [];
      if (!links.some(one => one.turn === link.turn && one.opened === link.opened)) { this.linksByReceipt.set(digest, [...links, link]); this.version += 1; }
      if (native && !this.linksByNative.has(native)) { this.linksByNative.set(native, link); this.version += 1; }
    }
  }

  /**
   * A record's turns with their user messages as sent, each named as the runtime named it (`@@@turn-identity`): the
   * turn its opening prompt was sent in, found by the id the agent gave that message, else by the prompt's receipt
   * when exactly one turn was opened with those words. A turn the record opened with a prompt sent into a running turn
   * is that turn, and goes into it. A turn that does not change is the same object.
   */
  restore(turns: readonly TranscriptTurn[]): TranscriptTurn[] {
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
      const found = this.nameOf(restored);
      if ('miss' in found && found.miss === 'no-receipt') complete = false;
      const next = 'link' in found ? renamed(restored, found.link) : restored;
      if ('miss' in found) this.misses.set(next.id, found.miss);
      else this.misses.delete(next.id);
      this.restored.set(turn, { version: this.version, complete, turn: next });
      return next;
    });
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

  private nameOf(turn: TranscriptTurn): { link: PromptTurn } | { miss: TurnNameMiss } {
    const opening = turn.items.find((item): item is Extract<TranscriptItem, { kind: 'message' }> => item.kind === 'message' && item.role === 'user');
    if (!opening) return { miss: 'not-a-prompt' };
    const native = /:message:(.+)$/.exec(opening.id)?.[1];
    const byNative = native === undefined ? undefined : this.linksByNative.get(native) ?? this.turns?.byNativeId(native);
    if (byNative) return { link: byNative };
    const digest = opening._meta?.[HOST_PROMPT_HASH];
    if (typeof digest !== 'string') return { miss: 'no-receipt' };
    const links = [...(this.linksByReceipt.get(digest) ?? []), ...(this.turns?.byReceipt(digest) ?? [])]
      .filter((one, index, all) => all.findIndex(other => other.turn === one.turn && other.opened === one.opened) === index);
    if (links.length === 0) return { miss: 'no-receipt' };
    if (links.length > 1) return { miss: 'ambiguous' };
    return { link: links[0]! };
  }

  private restoreItem(item: TranscriptItem): { item: TranscriptItem; unknown: boolean } {
    if (item.kind !== 'message' || item.role !== 'user' || typeof item._meta?.[HOST_PROMPT_HASH] === 'string') return { item, unknown: false };
    const digest = recordedPromptDigest(item);
    const sent = this.lookup(digest);
    const marked = { ...item, _meta: { ...item._meta, [HOST_PROMPT_HASH]: digest } };
    if (!sent) return { item: marked, unknown: sent === undefined };
    const { files: _recorded, annotations: _annotations, ...rest } = marked;
    return { item: { ...rest, text: sent.text, content: [{ type: 'text', text: sent.text }], ...(sent.files?.length ? { files: sent.files } : {}),
      ...(sent.annotations?.length ? { annotations: sent.annotations } : {}) }, unknown: false };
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
