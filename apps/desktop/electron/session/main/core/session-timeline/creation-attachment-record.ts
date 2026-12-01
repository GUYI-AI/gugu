import type { SessionCreateAttachmentDraftRequest, SessionCreateAttachmentDraftResult } from '@gugu/session-core/session-record/creation-attachment-protocol';
import type { TurnFileRef } from '@gugu/session-core/session-record/contract';

export type CreationIntent = {
  version: 1; ownerId: string; deviceId: string; fingerprint: string;
  conversationId: string; request: SessionCreateAttachmentDraftRequest;
};
export type CreationStages = {
  intent: CreationIntent;
  creating: { conversationId: string };
  created: SessionCreateAttachmentDraftResult;
  admissionProtocol: { version: 2 };
  prepared: { placementKey: string; files: TurnFileRef[] };
  admitting: { initialMessageId: string; placementKey: string };
  admitted: { initialMessageId: string };
};
export type CreationAttachmentJournal = {
  read<K extends keyof CreationStages>(stage: K): Promise<CreationStages[K] | null>;
  append<K extends keyof CreationStages>(stage: K, value: CreationStages[K]): Promise<boolean>;
};
/** Storage capacity, not truncation: refuse before creating a task or allocating an unbounded read. */
export const MAX_CREATION_RECORD_BYTES = 64 * 1024 * 1024;
export function attachmentCreationUnverified(message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code: 'attachment_creation_unverified' });
}
export function creationRecordText(value: unknown): string {
  const text = JSON.stringify(value);
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_CREATION_RECORD_BYTES) {
    throw attachmentCreationUnverified('The attachment creation record exceeds its storage capacity');
  }
  return text;
}
