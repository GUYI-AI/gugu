import { readDeliveryEnvelope } from './deliveryEnvelope';

/** Absence describes the checked native snapshot, never proof that its writer has finished. */
export type NativeInputEvidence =
  | { state: 'received'; nativeReceiptId: string }
  | { state: 'absent'; reason: 'native_input_absent' }
  | { state: 'incomplete'; reason: string; detail?: string };
export type NativeInputLookup = ((input: { id: string; text: string }) => Promise<NativeInputEvidence>) & {
  /** Recheck external session bindings synchronously after the consumer's final await, before committing evidence. */
  isCurrent?(): boolean;
};

export function deliverySourceIds(text: string): string[] {
  return readDeliveryEnvelope(text)?.segments.flatMap(segment => segment.facts?.messageId
    ? [segment.facts.messageId.replace(/^msg:/, '')] : []) ?? [];
}

/** Stable input identities only: identical prose, a reply or a partial batch is not a receipt. */
export function matchesDeliveryIdentity(input: { id: string; text: string },
  message: { id: string; text: string; clientMessageId?: string | null }): boolean {
  if (message.clientMessageId === input.id || message.id === input.id
    || (input.id.length >= 16 && message.id.includes(input.id))) return true;
  const ids = deliverySourceIds(input.text);
  if (!ids.length) return false;
  const native = new Set(deliverySourceIds(message.text));
  return ids.every(id => native.has(id));
}

/** An input's source ids, read once per input (the same input is looked up in every turn's index). */
const inputIds = new WeakMap<object, { text: string; ids: string[] }>();
function inputSourceIds(input: { text: string }): string[] {
  const kept = inputIds.get(input);
  if (kept?.text === input.text) return kept.ids;
  const ids = deliverySourceIds(input.text);
  inputIds.set(input, { text: input.text, ids });
  return ids;
}

type IdentityMessage = { id: string; text: string; clientMessageId?: string | null };
export type DeliveryIdentityIndex<M extends IdentityMessage> = { first(input: { id: string; text: string }): M | undefined };

/**
 * @@@identity-index - `matchesDeliveryIdentity` asked of many messages at once: the first of `messages` each input
 * matches, by the same rule. Every message's identities (its ids, the source ids of its envelope) are read once, when
 * the index is made; an input is then looked up, not compared with each message. A long-running session asks this for
 * every message it was ever sent against every message of a turn, on every update of the turn that runs.
 */
export function deliveryIdentityIndex<M extends IdentityMessage>(messages: readonly M[]): DeliveryIdentityIndex<M> {
  const byId = new Map<string, number>();
  const byClient = new Map<string, number>();
  const bySource = new Map<string, number[]>();
  const sources: Set<string>[] = [];
  // An input id inside a message id: every stretch of the message ids as long as such an input id, made once per length.
  const within = new Map<number, Map<string, number>>();
  messages.forEach((message, index) => {
    if (!byId.has(message.id)) byId.set(message.id, index);
    if (typeof message.clientMessageId === 'string' && !byClient.has(message.clientMessageId)) byClient.set(message.clientMessageId, index);
    const own = new Set(deliverySourceIds(message.text));
    sources.push(own);
    for (const id of own) {
      const list = bySource.get(id);
      if (list) list.push(index);
      else bySource.set(id, [index]);
    }
  });
  const stretches = (length: number) => {
    let kept = within.get(length);
    if (kept) return kept;
    within.set(length, kept = new Map());
    messages.forEach(({ id }, index) => {
      for (let at = 0; at + length <= id.length; at += 1) {
        const stretch = id.slice(at, at + length);
        if (!kept!.has(stretch)) kept!.set(stretch, index);
      }
    });
    return kept;
  };
  return {
    first(input) {
      let found = Math.min(byClient.get(input.id) ?? Infinity, byId.get(input.id) ?? Infinity);
      if (input.id.length >= 16) found = Math.min(found, stretches(input.id.length).get(input.id) ?? Infinity);
      const ids = inputSourceIds(input);
      if (ids.length) {
        const match = bySource.get(ids[0]!)?.find(index => ids.every(id => sources[index]!.has(id)));
        if (match !== undefined) found = Math.min(found, match);
      }
      return found === Infinity ? undefined : messages[found];
    },
  };
}

/**
 * The other way round (@@@identity-index): where in `inputs` is each input a message matches, by
 * `matchesDeliveryIdentity`, in order. Made once for the inputs; a message then costs its own ids, however many inputs
 * there are.
 */
export function deliveryInputIndex(inputs: readonly { id: string; text: string }[]): { matching(message: IdentityMessage): number[] } {
  const byId = new Map<string, number[]>();
  const bySource = new Map<string, number[]>();
  const lengths = new Set<number>();
  const add = (map: Map<string, number[]>, key: string, index: number) => {
    const list = map.get(key);
    if (list) list.push(index);
    else map.set(key, [index]);
  };
  inputs.forEach((input, index) => {
    add(byId, input.id, index);
    if (input.id.length >= 16) lengths.add(input.id.length);
    const ids = inputSourceIds(input);
    if (ids.length) add(bySource, ids[0]!, index);
  });
  return {
    matching(message) {
      const found = new Set<number>();
      const take = (list: readonly number[] | undefined) => { for (const index of list ?? []) found.add(index); };
      if (typeof message.clientMessageId === 'string') take(byId.get(message.clientMessageId));
      take(byId.get(message.id));
      for (const length of lengths) {
        for (let at = 0; at + length <= message.id.length; at += 1) {
          take(byId.get(message.id.slice(at, at + length)));
        }
      }
      const own = deliverySourceIds(message.text);
      if (own.length) {
        const native = new Set(own);
        for (const id of native) take(bySource.get(id)?.filter(index => inputSourceIds(inputs[index]!).every(one => native.has(one))));
      }
      return [...found].sort((a, b) => a - b);
    },
  };
}
