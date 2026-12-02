import { isDeepStrictEqual } from 'node:util';
import type { SessionpageSessionSendRequest } from '@gugu/session-core/session-record/contract';
import type { TurnAnnotation, PromptAttachment } from '@gugu/session-core/acp/client';
import type { SessionMessageDelivery } from '@shared/core/sessions/sessions';
import { readAcceptedMessage } from '../sessions/sendMessage';
import { runtimeForkInput } from '../sessions/session-life-forks';
import { inspectCreationInputCustody, type CreationCustodyEvidence } from './creation-attachment-recovery';

export type InputAdmissionPayload = {
  conversationId: string;
  text: string;
  clientMessageId?: string;
  files?: SessionpageSessionSendRequest['files'];
  attachments?: PromptAttachment[];
  annotations?: TurnAnnotation[];
  steerIfBusy?: true;
};

export function sameInput(a: InputAdmissionPayload, b: InputAdmissionPayload): boolean {
  return a.text.trim() === b.text.trim()
    && a.steerIfBusy === b.steerIfBusy
    && isDeepStrictEqual(a.files ?? [], b.files ?? [])
    && isDeepStrictEqual(a.attachments ?? [], b.attachments ?? [])
    && isDeepStrictEqual(a.annotations ?? [], b.annotations ?? []);
}

/** Message metadata as written by the send path (`sourceInput`) and the pending queue (`delivery`). */
type ReceiptMetadata = {
  kind: string;
  sourceInput?: { text: string; files?: SessionMessageDelivery['files']; attachments?: SessionMessageDelivery['attachments']; annotations?: SessionMessageDelivery['annotations'] };
  delivery?: SessionMessageDelivery;
};

function acceptedReceiptInput(
  input: InputAdmissionPayload,
  receipt: NonNullable<ReturnType<typeof readAcceptedMessage>>,
): 'accepted' | 'uncertain' {
  if (receipt.sessionId !== input.conversationId || receipt.sender !== 'user') return 'uncertain';
  const metadata: ReceiptMetadata | null = receipt.metadata ? JSON.parse(receipt.metadata) : null;
  if (metadata?.kind !== 'ordinary-message' && metadata?.kind !== 'session-direct') return 'uncertain';
  const original = metadata.sourceInput ?? { text: receipt.content, files: metadata.delivery?.files, attachments: metadata.delivery?.attachments, annotations: metadata.delivery?.annotations };
  return sameInput(input, { ...input, ...original, steerIfBusy: metadata.delivery?.steerIfBusy }) ? 'accepted' : 'uncertain';
}

/** A lost ACK cannot undo custody. Check the original receipt before refusing a replay. */
export function priorInputAdmission(input: InputAdmissionPayload): 'accepted' | 'uncertain' | null {
  if (!input.clientMessageId) return null;
  const fork = runtimeForkInput(input.conversationId, input.clientMessageId);
  if (fork) return sameInput(input, { ...input, text: fork.message.text,
    files: fork.message.delivery?.files, attachments: fork.message.delivery?.attachments, annotations: fork.message.delivery?.annotations, steerIfBusy: fork.message.delivery?.steerIfBusy }) ? 'accepted' : 'uncertain';
  const receipt = readAcceptedMessage(input.clientMessageId);
  if (!receipt) return null;
  return acceptedReceiptInput(input, receipt);
}

/** Creation recovery must read durable ownership, not an in-memory fork or a caller reply. */
export function readCreationInputCustody(input: InputAdmissionPayload): CreationCustodyEvidence {
  if (!input.clientMessageId) return 'conflict';
  try { return inspectCreationInputCustody(input, readAcceptedMessage(input.clientMessageId)); }
  catch { return 'unavailable'; }
}
