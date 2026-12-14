import { isDeepStrictEqual } from 'node:util';
import { isStoredPictureSize, upgradeStoredTurnFiles } from '@gugu/core/shared/ui/fileLinkLines';
import type { TurnAnnotation, PromptAttachment, PromptInput } from '@gugu/session-core/acp/client';
import type { SessionMessageDelivery } from '@shared/core/sessions/sessions';
import { readAcceptedMessage } from '../sessions/sendMessage';
import { runtimeForkInput } from '../sessions/session-life-forks';

/**
 * @@@legacy-shim - a client released before a turn's files were linked in its words sends them beside the words
 * (`files`): they become the same file link lines a current client writes (`upgradeStoredTurnFiles`, as stored turns
 * are read), so the turn shows its files and its agent reads them like any other. Remove with the other 0.3.15-era
 * shims, once clients from before this change are under 5% of 14-day heartbeats.
 */
export function withLegacyTurnFiles(text: string, files: unknown): string {
  return upgradeStoredTurnFiles({ text, files }).text;
}

export type InputAdmissionPayload = {
  conversationId: string;
  text: string;
  clientMessageId?: string;
  legacyFiles?: readonly unknown[];
  attachments?: PromptAttachment[];
  annotations?: TurnAnnotation[];
  /** Display only (`PromptInput.pictureSizes`): not part of what was sent, so a replay is matched without it. */
  pictureSizes?: PromptInput['pictureSizes'];
  steerIfBusy?: true;
  /** Only the host's rejection follow-up. Never copied from sessionSendInput. */
  afterTurn?: true;
};

/** Keep the original attachment identities for old receipts while passing the agent its full prompt. */
export function sessionSendInput({ conversationId, text, clientMessageId, attachments, annotations, pictureSizes, steerIfBusy, files }: InputAdmissionPayload & { files?: unknown }): InputAdmissionPayload {
  const sizes = Object.entries(pictureSizes ?? {}).filter(([, size]) => isStoredPictureSize(size));
  return { conversationId, clientMessageId, attachments, annotations, steerIfBusy, text: withLegacyTurnFiles(text, files),
    ...(sizes.length ? { pictureSizes: Object.fromEntries(sizes) } : {}),
    ...(Array.isArray(files) && files.length ? { legacyFiles: files } : {}) };
}

export function sameInput(a: InputAdmissionPayload, b: InputAdmissionPayload): boolean {
  return a.text.trim() === b.text.trim()
    && isDeepStrictEqual(a.legacyFiles ?? [], b.legacyFiles ?? [])
    && a.steerIfBusy === b.steerIfBusy
    && isDeepStrictEqual(a.attachments ?? [], b.attachments ?? [])
    && isDeepStrictEqual(a.annotations ?? [], b.annotations ?? []);
}

type ReceiptMetadata = { kind: string; delivery?: SessionMessageDelivery;
  sourceInput?: Pick<InputAdmissionPayload, 'text' | 'attachments' | 'annotations'> };

function matchReceipt(input: InputAdmissionPayload, text: string, delivery?: SessionMessageDelivery, source?: ReceiptMetadata['sourceInput']) {
  const original = source ?? { text, attachments: delivery?.attachments, annotations: delivery?.annotations };
  const storedFiles = 'files' in original ? original.files : delivery && 'files' in delivery ? delivery.files : undefined;
  return sameInput(input, { ...input, ...original, text: withLegacyTurnFiles(original.text, storedFiles),
    legacyFiles: Array.isArray(storedFiles) ? storedFiles : input.legacyFiles, steerIfBusy: delivery?.steerIfBusy }) ? 'accepted' : 'uncertain';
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

