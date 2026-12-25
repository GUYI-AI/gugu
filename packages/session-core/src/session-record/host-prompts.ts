import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import { STORED_PICTURE_SIZES, type StoredPictureSize, upgradeStoredTurnFiles } from '@gugu/core/shared/ui/fileLinkLines';
import { HOST_PROMPT_HASH, indexNativePrompts, indexPromptTurns, ownMessageId, recordedPromptDigest, sameHostPrompt, type HostPrompt, type PromptTurn } from '../acp/native-prompt';

/** The host's own receipts of what a person sent (`native-prompt-receipts`), by digest: undefined = none kept. */
export type HostPromptReceipts = (digest: string) => HostPrompt | null | undefined;

/** The host's links from a prompt to the turn it was sent in (`native-prompt-receipts`): by receipt, and by the agent's id. */
export type PromptTurnReceipts = { byReceipt(digest: string): PromptTurn[]; byNativeId(nativeId: string): PromptTurn | undefined };

/** Why a record's turn kept the record's own name: no prompt opened it, no turn was kept for its prompt, or several were. */
type TurnNameMiss = 'not-a-prompt' | 'no-receipt' | 'ambiguous';

/**
 * What `HostPrompts.learn` reads of a runtime turn: its name, its person's messages, and the messages and thoughts the
 * agent numbered (their ids alone). A fold on another thread learns from this, not from the whole turn as it streams.
 */
export function learnable(turn: TranscriptTurn): TranscriptTurn {
  const items = turn.items.flatMap((item): TranscriptItem[] => {
    if (item.kind === 'message' && item.role === 'user') return [item];
    return ownMessageId(item) ? [{ kind: item.kind, id: item.id, seq: item.seq, ...('role' in item ? { role: item.role } : {}), text: '' } as TranscriptItem] : [];
  });
  return { id: turn.id, seq: turn.seq, initiator: turn.initiator, ...(turn.referenceId ? { referenceId: turn.referenceId } : {}), items };
}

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
  /**
   * @@@named-by-keys - when each key last changed (`d:` a sent prompt's digest, `r:` a receipt's links, `n:` an agent
   * message id). A turn not named yet is looked at again only when a key it was looked up by changed: a long session
   * has thousands of such turns, and the runtime adds a key with nearly every message, so looking at all of them on
   * each change cost seconds of the host's one thread per message.
   */
  private readonly changedAt = new Map<string, number>();
  private restored = new WeakMap<TranscriptTurn, { version: number; complete: boolean; keys: readonly string[]; turn: TranscriptTurn }>();
  /** Links learned live and user receipts read back while restoring the record. */
  private readonly linksByReceipt = new Map<string, PromptTurn[]>();
  private readonly linksByNative = new Map<string, PromptTurn>();
  /** Message ids the host's copy has no turn for (`byNative`). */
  private readonly unnamed = new Set<string>();
  private readonly joinedCache = new WeakMap<TranscriptTurn, { parts: TranscriptTurn[]; turn: TranscriptTurn }>();
  private readonly joinedOf = new WeakMap<TranscriptTurn, number>();

  constructor(private readonly receipts?: HostPromptReceipts, private readonly turns?: PromptTurnReceipts) {}

  /**
   * The record's turns `turns` are stored (@@@no-resident-turns): what was kept to name them goes, by the digests of their
   * prompts and the ids the agent gave their messages. A prompt sent again with the same words is named from the host's
   * receipts, read again when it is folded.
   */
  forget(turns: readonly TranscriptTurn[]): void {
    for (const turn of turns) {
      for (const item of turn.items) {
        if (item.kind === 'message' && item.role === 'user') {
          const kept = item._meta?.[HOST_PROMPT_HASH];
          const digest = typeof kept === 'string' ? kept : recordedPromptDigest(item);
          this.known.delete(digest); this.missed.delete(digest); this.linksByReceipt.delete(digest);
          this.changedAt.delete(`d:${digest}`); this.changedAt.delete(`r:${digest}`);
        }
        const native = ownMessageId(item);
        if (native !== undefined) { this.linksByNative.delete(native); this.unnamed.delete(native); this.changedAt.delete(`n:${native}`); }
      }
    }
  }

  /** Changes whenever `restore` may name a turn differently. */
  get revision(): number {
    return this.version;
  }

  private changed(key: string): void {
    this.version += 1;
    this.changedAt.set(key, this.version);
  }

  /** The runtime's turn: what the person sent with each of its prompts, before any receipt is kept. */
  learn(turn: TranscriptTurn | null): void {
    if (!turn) return;
    for (const [digest, prompt] of indexNativePrompts(turn.items)) {
      if (this.known.has(digest) && sameHostPrompt(this.known.get(digest), prompt)) continue;
      this.known.set(digest, this.known.has(digest) ? null : prompt);
      this.missed.delete(digest);
      this.changed(`d:${digest}`);
    }
    for (const { digest, native, link } of indexPromptTurns(turn)) {
      if (digest !== undefined) {
        const links = this.linksByReceipt.get(digest) ?? [];
        if (!links.some(one => one.turn === link.turn && one.opened === link.opened)) { this.linksByReceipt.set(digest, [...links, link]); this.changed(`r:${digest}`); }
      }
      if (native) {
        const prior = this.linksByNative.get(native);
        if (!prior || (prior.turn === link.turn && !prior.clientMessageId && link.clientMessageId)) {
          this.linksByNative.set(native, link);
          this.changed(`n:${native}`);
        }
      }
    }
  }

  /**
   * A record's turns with their user messages as sent, each named as the runtime named it (`@@@turn-identity`): the
   * turn that held a message the agent numbered in it (`nameOf`), else the one turn its opening prompt's receipt was
   * opened with. A turn the record opened with a prompt sent into a running turn
   * is that turn, and goes into it. A turn that does not change is the same object.
   */
  restore(turns: readonly TranscriptTurn[]): TranscriptTurn[] {
    const named = turns.map((turn) => {
      const cached = this.restored.get(turn);
      if (cached && (cached.complete || cached.keys.every(key => (this.changedAt.get(key) ?? 0) <= cached.version))) return cached.turn;
      let complete = true;
      const keys: string[] = [];
      const items = turn.items.map((item) => {
        const one = this.restoreItem(item);
        if (one.unknown) { complete = false; keys.push(`d:${one.digest}`); }
        const message = one.item;
        // A recorded echo can reach a remote viewer while the host still draws the creation row.
        // Only the native user item's own receipt identifies the input, even for repeated prompts.
        if (message.kind !== 'message' || message.role !== 'user' || message._meta?.guguClientMessageId) return message;
        const native = message._meta?.guguNativeMessageId;
        if (typeof native !== 'string') return message;
        const client = this.byNative(native)?.clientMessageId;
        if (!client) {
          complete = false;
          keys.push(`n:${native}`);
          return message;
        }
        return { ...message, _meta: { ...message._meta, guguClientMessageId: client } };
      });
      const restored = items.every((item, index) => item === turn.items[index]) ? turn : { ...turn, items };
      const found = this.nameOf(restored, keys);
      // A turn not named yet can still be: by a receipt kept later, or by an id the agent gives at the end of the turn.
      if ('miss' in found && found.miss !== 'not-a-prompt') complete = false;
      const next = 'link' in found ? renamed(restored, found.link) : restored;
      this.restored.set(turn, { version: this.version, complete, keys, turn: next });
      return next;
    });
    return this.joined(named);
  }

  /** How many of the turns `restore` was given `turn` stands for: more than one when it joined them. */
  partsOf(turn: TranscriptTurn): number {
    return this.joinedOf.get(turn) ?? 1;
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
        else { const turn = joinedTurn(parts); this.joinedCache.set(parts[0]!, { parts, turn }); this.joinedOf.set(turn, parts.length); out.push(turn); }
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
  private nameOf(turn: TranscriptTurn, keys: string[]): { link: PromptTurn } | { miss: TurnNameMiss } {
    const opening = turn.items.find((item): item is Extract<TranscriptItem, { kind: 'message' }> => item.kind === 'message' && item.role === 'user');
    const owned = opening ? [opening, ...turn.items.filter(item => item !== opening)] : turn.items;
    for (const item of owned) {
      const native = ownMessageId(item);
      if (native === undefined) continue;
      keys.push(`n:${native}`);
      const link = this.byNative(native);
      if (link) return { link };
    }
    if (!opening) return { miss: 'not-a-prompt' };
    const digest = opening._meta?.[HOST_PROMPT_HASH];
    if (typeof digest !== 'string') return { miss: 'no-receipt' };
    keys.push(`r:${digest}`);
    const links = [...(this.linksByReceipt.get(digest) ?? []), ...(this.turns?.byReceipt(digest) ?? [])]
      .filter((one, index, all) => all.findIndex(other => other.turn === one.turn && other.opened === one.opened) === index);
    if (links.length === 0) return { miss: 'no-receipt' };
    if (links.length > 1) return { miss: 'ambiguous' };
    return { link: links[0]! };
  }

  /**
   * The turn the agent's message `native` was in. A miss in the host's copy is remembered: an unnamed record turn's
   * messages are looked up again when a key of theirs changes, and the host keeps a link only for a turn the runtime
   * ran, which `learn` has seen first.
   */
  private byNative(native: string): PromptTurn | undefined {
    const learned = this.linksByNative.get(native);
    if (learned || this.unnamed.has(native)) return learned;
    const kept = this.turns?.byNativeId(native);
    if (!kept) this.unnamed.add(native);
    else if (kept.clientMessageId) this.linksByNative.set(native, kept);
    return kept;
  }

  private restoreItem(item: TranscriptItem): { item: TranscriptItem; unknown: false } | { item: TranscriptItem; unknown: true; digest: string } {
    if (item.kind !== 'message' || item.role !== 'user' || typeof item._meta?.[HOST_PROMPT_HASH] === 'string') return { item, unknown: false };
    const digest = recordedPromptDigest(item);
    const sent = this.lookup(digest);
    const marked = { ...item, _meta: { ...item._meta, [HOST_PROMPT_HASH]: digest } };
    if (sent === undefined) return { item: marked, unknown: true, digest };
    if (!sent) return { item: marked, unknown: false };
    const { annotations: _annotations, ...rest } = marked;
    // The pictures' sizes the live message carried; a receipt kept before files were linked in the words lists them
    // beside the words (read as one written today), with theirs.
    const sizes = new Map<string, StoredPictureSize>(Object.entries(sent.pictureSizes ?? {}));
    const restored = upgradeStoredTurnFiles({ ...rest, text: sent.text, ...('files' in sent ? { files: sent.files } : {}) },
      (id, size) => sizes.set(id, size));
    return { item: { ...restored, ...(sizes.size ? { _meta: { ...restored._meta, [STORED_PICTURE_SIZES]: Object.fromEntries(sizes) } } : {}), content: [{ type: 'text', text: restored.text }],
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
