import { isDeepStrictEqual } from 'node:util';
import type { TurnAnnotation, PromptAttachment } from '@gugu/session-core/acp/client';
import type { SessionMessageDelivery } from '@shared/core/sessions/sessions';
import { readAcceptedMessage } from '../sessions/sendMessage';
import { runtimeForkInput } from '../sessions/session-life-forks';

/**
 * @@@legacy-shim - a client released before a turn's files were linked in its words sends them beside the words
 * (`files`), each with the lines its agent reads (`promptText`): those lines go after the words, as such a host sent
 * them, so its turn arrives whole. Remove with the other 0.3.15-era shims, once clients from before this change are
 * under 5% of 14-day heartbeats.
 */
export function withLegacyTurnFiles(text: string, files: unknown): string {
  const lines = Array.isArray(files) ? files.flatMap((file: { promptText?: unknown } | null) =>
    typeof file?.promptText === 'string' && file.promptText.trim() ? [file.promptText] : []) : [];
  return lines.length ? [text.trim(), ...lines].filter(Boolean).join('\n\n') : text;
}

export type InputAdmissionPayload = {
  conversationId: string;
  text: string;
  clientMessageId?: string;
  attachments?: PromptAttachment[];
  annotations?: TurnAnnotation[];
  steerIfBusy?: true;
};

export function sameInput(a: InputAdmissionPayload, b: InputAdmissionPayload): boolean {
  return a.text.trim() === b.text.trim()
    && a.steerIfBusy === b.steerIfBusy
    && isDeepStrictEqual(a.attachments ?? [], b.attachments ?? [])
    && isDeepStrictEqual(a.annotations ?? [], b.annotations ?? []);
}

type ReceiptMetadata = { kind: string; delivery?: SessionMessageDelivery;
  sourceInput?: Pick<InputAdmissionPayload, 'text' | 'attachments' | 'annotations'> };

function matchReceipt(input: InputAdmissionPayload, text: string, delivery?: SessionMessageDelivery, source?: ReceiptMetadata['sourceInput']) {
  const original = source ?? { text, attachments: delivery?.attachments, annotations: delivery?.annotations };
  const storedFiles = 'files' in original ? original.files : delivery && 'files' in delivery ? delivery.files : undefined;
  return sameInput(input, { ...input, ...original, text: withLegacyTurnFiles(original.text, storedFiles), steerIfBusy: delivery?.steerIfBusy }) ? 'accepted' : 'uncertain';
}

/** A lost ACK cannot undo custody. Check the original receipt before refusing a replay. */
export function priorInputAdmission(input: InputAdmissionPayload): 'accepted' | 'uncertain' | null {
  if (!input.clientMessageId) return null;
  const fork = runtimeForkInput(input.conversationId, input.clientMessageId);
  if (fork) return matchReceipt(input, fork.message.text, fork.message.delivery);
  const receipt = readAcceptedMessage(input.clientMessageId);
  if (!receipt) return null;
  if (receipt.sessionId !== input.conversationId || receipt.sender !== 'user') return 'uncertain';
  const metadata: ReceiptMetadata | null = receipt.metadata ? JSON.parse(receipt.metadata) : null;
  if (metadata?.kind !== 'ordinary-message' && metadata?.kind !== 'session-direct') return 'uncertain';
  return matchReceipt(input, receipt.content, metadata.delivery, metadata.sourceInput);
}

