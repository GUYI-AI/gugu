import { readDeliveryEnvelope } from './deliveryEnvelope';

export function deliverySourceIds(text: string): string[] {
  return readDeliveryEnvelope(text)?.segments.flatMap(segment => segment.facts?.messageId
    ? [segment.facts.messageId.replace(/^msg:/, '')] : []) ?? [];
}

/**
 * A message a record or a journal holds, by what an input is recognised by in it: its id, the input's own id where the
 * host wrote it on, and the source ids of its envelope. Kept instead of the message, whose words may be long.
 */
export type InputEcho = { id: string; clientMessageId?: string; sources?: string[] };

export function inputEcho(message: { id: string; text: string; clientMessageId?: string | null }): InputEcho {
  const sources = deliverySourceIds(message.text);
  return { id: message.id, ...(message.clientMessageId ? { clientMessageId: message.clientMessageId } : {}), ...(sources.length ? { sources } : {}) };
}

/** Where a harness joins an input's id to others in an id of its own (`msg_gugu_<id>`, `<turn>:message:<id>`). */
const ID_JOINT = /[:_/@~#.]/;

/**
 * @@@echo-names - every name an input may be found by in `echo`: the one rule of what an input's echo is, asked of one
 * message or looked up in many. An input is echoed when the names hold its id (`ids`), or each of its envelope's
 * sources (`sources`); the same words, a reply or part of a batch are no echo. An id inside a longer one is found where
 * it is joined to the rest (`ID_JOINT`), which is every way a harness is known to write one.
 */
export function echoNames(echo: InputEcho): { ids: string[]; sources: string[] } {
  const ids = new Set([echo.id]);
  if (echo.clientMessageId) ids.add(echo.clientMessageId);
  const joints = [-1];
  for (let at = 0; at < echo.id.length; at += 1) if (ID_JOINT.test(echo.id[at]!)) joints.push(at);
  joints.push(echo.id.length);
  joints.forEach((from, index) => {
    for (const to of joints.slice(index + 1)) if (to - from - 1 >= 16) ids.add(echo.id.slice(from + 1, to));
  });
  return { ids: [...ids], sources: [...new Set(echo.sources ?? [])] };
}

export function isInputEcho(input: { id: string; text: string }, echo: InputEcho): boolean {
  const names = echoNames(echo);
  if (names.ids.includes(input.id)) return true;
  const sources = inputSourceIds(input);
  return sources.length > 0 && sources.every((id) => names.sources.includes(id));
}

/** An input's source ids, read once per input (the same input is looked up in every turn's index). */
const inputIds = new WeakMap<object, { text: string; ids: string[] }>();
export function inputSourceIds(input: { text: string }): string[] {
  const kept = inputIds.get(input);
  if (kept?.text === input.text) return kept.ids;
  const ids = deliverySourceIds(input.text);
  inputIds.set(input, { text: input.text, ids });
  return ids;
}

type IdentityMessage = { id: string; text: string; clientMessageId?: string | null };

export function matchesDeliveryIdentity(input: { id: string; text: string }, message: IdentityMessage): boolean {
  return isInputEcho(input, inputEcho(message));
}

export type DeliveryIdentityIndex<M extends IdentityMessage> = { first(input: { id: string; text: string }): M | undefined };

function add(map: Map<string, number[]>, key: string, index: number): void {
  const list = map.get(key);
  if (list) list.push(index);
  else map.set(key, [index]);
}

/**
 * @@@identity-index - `matchesDeliveryIdentity` asked of many messages at once: the first of `messages` each input
 * matches. Every message's names are read once, when the index is made; an input is then looked up, not compared with
 * each message. A long-running session asks this for every message it was ever sent against every message of a turn, on
 * every update of the turn that runs.
 */
export function deliveryIdentityIndex<M extends IdentityMessage>(messages: readonly M[]): DeliveryIdentityIndex<M> {
  const byId = new Map<string, number>();
  const bySource = new Map<string, number[]>();
  const names = messages.map((message) => echoNames(inputEcho(message)));
  names.forEach(({ ids, sources }, index) => {
    for (const id of ids) if (!byId.has(id)) byId.set(id, index);
    for (const id of sources) add(bySource, id, index);
  });
  return {
    first(input) {
      const ids = inputSourceIds(input);
      const whole = ids.length ? bySource.get(ids[0]!)?.find(index => ids.every(id => names[index]!.sources.includes(id))) : undefined;
      const found = Math.min(byId.get(input.id) ?? Infinity, whole ?? Infinity);
      return found === Infinity ? undefined : messages[found];
    },
  };
}

/**
 * The other way round (@@@identity-index): where in `inputs` is each input a message matches, in order. Made once for
 * the inputs; a message then costs its own names, however many inputs there are.
 */
export function deliveryInputIndex(inputs: readonly { id: string; text: string }[]): { matching(message: IdentityMessage): number[] } {
  const byId = new Map<string, number[]>();
  const bySource = new Map<string, number[]>();
  inputs.forEach((input, index) => {
    add(byId, input.id, index);
    const ids = inputSourceIds(input);
    if (ids.length) add(bySource, ids[0]!, index);
  });
  return {
    matching(message) {
      const { ids, sources } = echoNames(inputEcho(message));
      const found = new Set(ids.flatMap(id => byId.get(id) ?? []));
      for (const id of sources) for (const index of bySource.get(id) ?? []) {
        if (inputSourceIds(inputs[index]!).every(one => sources.includes(one))) found.add(index);
      }
      return [...found].sort((a, b) => a - b);
    },
  };
}
