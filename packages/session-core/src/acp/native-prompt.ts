import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
// Relative, not `@gugu/core`: the Hermes adapter runs this file under plain node, where only relative imports resolve.
import { STORED_PICTURE_SIZES } from '../../../core/src/shared/ui/fileLinkLines.ts';
import type { TurnAnnotation } from './models/turn-annotations';
import { HOST_PROMPT_HASH, SESSION_CONTEXT_SENT, TURN_CONTEXT_SENT, UNRECORDED_PROMPT, type SessionContextSent } from './native-prompt-key.ts';

/**
 * The text an agent records for a prompt: its text blocks (resources as their text) joined by line, as Hermes submits it
 * and as Codex records it. Images remain separate attachments.
 */
export function nativePromptText(blocks: unknown): { text: string; images: { data: string; mimeType: string }[] } {
  const list = Array.isArray(blocks) ? blocks as Record<string, unknown>[] : [];
  const texts: string[] = [];
  const images: { data: string; mimeType: string }[] = [];
  for (const block of list) {
    if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
    else if (block.type === 'image' && typeof block.data === 'string') images.push({ data: block.data, mimeType: String(block.mimeType ?? 'image/png') });
    else if (block.type === 'resource_link' && typeof block.uri === 'string') texts.push(block.uri);
    else if (block.type === 'resource' && typeof (block.resource as Record<string, unknown> | undefined)?.text === 'string') texts.push(String((block.resource as Record<string, unknown>).text));
  }
  return { text: texts.join('\n'), images };
}

export { HOST_PROMPT_HASH, SESSION_CONTEXT_SENT, TURN_CONTEXT_SENT, UNRECORDED_PROMPT, type SessionContextSent };

/**
 * A recorded user message's `_meta` key: the digest of its text as the record holds it, taken before the session context
 * Gugu sent in front of it was taken out (`markTurn`). Its receipt is that of the whole prompt sent, context included.
 */
export const RECORDED_PROMPT_DIGEST = 'guguRecordedPromptSha256';
// Not node:crypto: the iOS agent bundle runs this in JavaScriptCore (scripts/build/build-ios-agent.mjs, platform browser).
const hash = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));
/**
 * The receipt a host prompt carries for the native text its agent recorded for it. The host keeps the person's words;
 * the agent's record holds what was sent (with the host's attachment lines and context), so only the receipt ties them.
 */
export const nativePromptDigest = hash;
/**
 * The receipt of a prompt sent as these blocks: the one place that says how blocks become the text a receipt is of. The
 * host takes it when it sends (`nativePromptMeta`); a record rebuilds the blocks it holds and takes it the same way.
 */
export const sentPromptDigest = (blocks: unknown): string => hash(nativePromptText(blocks).text);
export const nativePromptMeta = (blocks: unknown): Record<string, string> => ({ [HOST_PROMPT_HASH]: sentPromptDigest(blocks) });

/**
 * The receipt of a user message as an agent's record holds it: its text blocks joined by line, as `nativePromptText`
 * joins the blocks sent. Codex records one joined text, Claude one block per block sent; both read back the same.
 */
export function recordedPromptDigest(message: { text: string; content?: readonly { type: string; text?: unknown }[]; _meta?: Record<string, unknown> }): string {
  const native = message._meta?.[RECORDED_PROMPT_DIGEST];
  if (typeof native === 'string') return native;
  return sentPromptDigest(message.content?.filter(block => block.type === 'text') ?? [{ type: 'text', text: message.text }]);
}

/** What the person sent with a prompt: their own words (the files they attached are linked in them) and the comments they left. */
/** `pictureSizes`: the linked pictures' sizes the live message carried (`STORED_PICTURE_SIZES`), restored with the words. */
export type HostPrompt = { text: string; annotations?: TurnAnnotation[]; pictureSizes?: Record<string, { width: number; height: number }> };
export type NativePromptIndex = ReadonlyMap<string, HostPrompt | null>;

/** Only host-persisted user rows supply a boundary; a provider row or a tag name cannot supply one. */
export function indexNativePrompts(messages: Iterable<{ kind: string; role?: string; text?: string; annotations?: TurnAnnotation[]; _meta?: Record<string, unknown> }>): NativePromptIndex {
  const index = new Map<string, HostPrompt | null>();
  for (const item of messages) {
    const digest = item._meta?.[HOST_PROMPT_HASH];
    if (item.kind !== 'message' || item.role !== 'user' || typeof item.text !== 'string' || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) continue;
    const sizes = item._meta?.[STORED_PICTURE_SIZES];
    const prompt: HostPrompt = { text: item.text, ...(item.annotations?.length ? { annotations: item.annotations } : {}),
      ...(sizes && typeof sizes === 'object' ? { pictureSizes: sizes as NonNullable<HostPrompt['pictureSizes']> } : {}) };
    // Identical flattened bytes can have two original block boundaries. Do not guess in that case.
    if (index.has(digest) && !sameHostPrompt(index.get(digest), prompt)) index.set(digest, null);
    else index.set(digest, prompt);
  }
  return index;
}

/**
 * Which turn a prompt the host sent opened, or joined while that turn ran (`@@@turn-identity` in the reducer): the
 * runtime's name for the turn, kept with the prompt's receipt so the record's copy of the turn takes that name.
 */
export type PromptTurn = { turn: string; referenceId: string; opened: boolean; clientMessageId?: string };

/**
 * The id the agent itself gave a message or thinking item: on a user message, the id the agent returned for it
 * (`guguNativeMessageId`) when it has one; else what follows `:message:` / `:thinking:` in the item id (`ids.ts`),
 * unless the reducer made it up (`auto:`). A runtime's user message without one is numbered by the host alone.
 */
export function ownMessageId(item: { kind?: string; id?: string; role?: string; _meta?: Record<string, unknown> }): string | undefined {
  if (item.kind !== 'message' && item.kind !== 'thinking') return undefined;
  const native = item.role === 'user' ? item._meta?.guguNativeMessageId : undefined;
  if (typeof native === 'string' && native) return native;
  const own = item.id ? /^.*?:(?:message|thinking):(.+)$/.exec(item.id)?.[1] : undefined;
  return own && !own.startsWith('auto:') ? own : undefined;
}

/** The same publication alias on a runtime message and the agent's recorded copy. Never use message text. */
export function nativePublicationRecordKey(item: Parameters<typeof ownMessageId>[0]): string | undefined {
  const nativeId = ownMessageId(item);
  return nativeId === undefined ? undefined : `native-publication:${item.role}:${nativeId}`;
}

/**
 * What names a runtime turn (`@@@turn-identity`): the receipt of each prompt it holds (the digest of the native text),
 * and every message id the agent itself numbered in it, the person's (`guguNativeMessageId`) or its own, which its
 * record keeps too. Only a turn the runtime named (`referenceId`) has any; its first user message opened it, the others
 * joined it. The agent's own messages name the turn as a whole (`opened`).
 */
export function indexPromptTurns(turn: { id: string; referenceId?: string; items: readonly { kind: string; id?: string; role?: string; _meta?: Record<string, unknown> }[] }):
  { digest?: string; native?: string; link: PromptTurn }[] {
  if (!turn.referenceId) return [];
  const out: { digest?: string; native?: string; link: PromptTurn }[] = [];
  const whole: PromptTurn = { turn: turn.id, referenceId: turn.referenceId, opened: true };
  let opened = true;
  for (const item of turn.items) {
    if (item.kind === 'message' && item.role === 'user') {
      const digest = item._meta?.[HOST_PROMPT_HASH];
      const native = item._meta?.guguNativeMessageId;
      const receipt = typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) ? { digest } : {};
      if ('digest' in receipt || typeof native === 'string') {
        const client = item._meta?.guguClientMessageId;
        const link: PromptTurn = { turn: turn.id, referenceId: turn.referenceId, opened };
        if (typeof native === 'string' && typeof client === 'string' && client) link.clientMessageId = client;
        out.push({ ...receipt, ...(typeof native === 'string' ? { native } : {}), link });
      }
      opened = false;
      continue;
    }
    const native = ownMessageId(item);
    if (native) out.push({ native, link: whole });
  }
  return out;
}

export function sameHostPrompt(a: HostPrompt | null | undefined, b: HostPrompt | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function originalNativePrompt(nativeText: string, index: NativePromptIndex): string | null | undefined {
  const prompt = index.get(hash(nativeText));
  return prompt === undefined || prompt === null ? prompt : prompt.text;
}
