import { ATTACHMENT_UPLOAD_CHUNK_BYTES, type AttachmentUploadSpec, type AttachmentUploadState, type AttachmentUploadChunk } from '@gugu/session-core/session-record/contract';

type RejectedAttachmentChunk = { status: 'rejected'; reason: unknown };

export type AttachmentUploadTransport = {
  begin(spec: AttachmentUploadSpec): Promise<AttachmentUploadState>;
  status(spec: AttachmentUploadSpec): Promise<AttachmentUploadState>;
  write(chunk: AttachmentUploadChunk): Promise<AttachmentUploadState>;
  commit(spec: AttachmentUploadSpec): Promise<AttachmentUploadState>;
  abort(spec: AttachmentUploadSpec): Promise<unknown>;
};
export type AttachmentUploadContext = {
  spec?: AttachmentUploadSpec;
  source?: Blob;
  scope?: string;
  started?: boolean;
  restartRequired?: boolean;
};
async function attachmentSha256(bytes: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}

type ResumeSessionAttachmentInput = {
  source: Blob; itemId: string; name: string; scope: string; context: AttachmentUploadContext;
  transport: AttachmentUploadTransport; signal?: AbortSignal;
  onProgress?: (received: number, total: number) => void;
  onPhase?: (phase: 'uploading' | 'resuming' | 'confirming') => void;
};

type AttachmentChunkResult = PromiseFulfilledResult<void> | RejectedAttachmentChunk;

function prepareAttachmentContext(context: AttachmentUploadContext, input: ResumeSessionAttachmentInput): void {
  if (context.scope && context.scope !== input.scope) throw new Error('The upload belongs to a different task workspace');
  if (context.restartRequired) { context.spec = undefined; context.started = false; context.restartRequired = false; }
}

function invalidAcknowledgedBytes(state: AttachmentUploadState, spec: AttachmentUploadSpec): boolean {
  return !Number.isSafeInteger(state.received) || state.received < 0 || state.received > spec.size
    || (state.state === 'committed' && state.received !== spec.size);
}

function validateAttachmentAcknowledgement(state: AttachmentUploadState, spec: AttachmentUploadSpec): AttachmentUploadState {
  if (!state || !['uploading', 'committed'].includes(state.state) || state.total !== spec.size
    || invalidAcknowledgedBytes(state, spec)
    || !Number.isSafeInteger(state.chunkBytes) || state.chunkBytes <= 0 || state.chunkBytes > ATTACHMENT_UPLOAD_CHUNK_BYTES
    || state.workspacePath !== `.gugu/attachments/${spec.itemId}/${spec.name}`) throw new Error('Invalid attachment upload acknowledgement');
  return state;
}

function uploadBlockBinary(bytes: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return binary;
}

function checkAttachmentChunkResults(settled: AttachmentChunkResult[], preparationFailure: { error: unknown } | undefined): void {
  if (preparationFailure) throw preparationFailure.error;
  const failed = settled.find((result): result is RejectedAttachmentChunk => result.status === 'rejected');
  if (failed) throw failed.reason;
}

function checkAttachmentUploadActive(signal: AbortSignal | undefined): void {
  signal?.throwIfAborted();
}

function noteAttachmentUploadProgress(input: ResumeSessionAttachmentInput, signal: AbortSignal | undefined,
  received: number, spec: AttachmentUploadSpec): void {
  if (!signal?.aborted) input.onProgress?.(received, spec.size);
}

function requireCommittedAttachment(committed: AttachmentUploadState, spec: AttachmentUploadSpec): string {
  if (committed.state !== 'committed' || committed.received !== spec.size) throw new Error('The attachment was not committed');
  return committed.workspacePath;
}

function noteLostAttachmentUpload(context: AttachmentUploadContext, error: unknown): void {
  if (['upload_lost', 'upload_expired'].includes((error as { code?: string })?.code ?? '')) context.restartRequired = true;
}

function requireSameAttachmentRepresentation(spec: AttachmentUploadSpec, input: ResumeSessionAttachmentInput): void {
  if (spec.itemId !== input.itemId || spec.name !== input.name) throw new Error('The upload representation changed');
}

function noteAttachmentTransferPhase(input: ResumeSessionAttachmentInput, wasStarted: boolean | undefined, confirmed: number): void {
  input.onPhase?.(wasStarted && confirmed > 0 ? 'resuming' : 'uploading');
}

/** The context belongs to one selected representation and survives ordinary retries. */
export async function resumeSessionAttachment(input: ResumeSessionAttachmentInput): Promise<string> {
  const { context, transport, signal } = input;
  checkAttachmentUploadActive(signal);
  prepareAttachmentContext(context, input);
  if (!context.spec) {
    const bytes = await (context.source ?? input.source).arrayBuffer();
    checkAttachmentUploadActive(signal);
    context.source = new Blob([bytes], { type: input.source.type });
    context.scope = input.scope;
    context.spec = { uploadId: crypto.randomUUID(), itemId: input.itemId, name: input.name, size: bytes.byteLength, sha256: await attachmentSha256(bytes) };
  }
  const spec = context.spec;
  requireSameAttachmentRepresentation(spec, input);
  const source = context.source!;
  const validate = (state: AttachmentUploadState) => validateAttachmentAcknowledgement(state, spec);
  let aborting: Promise<unknown> | undefined;
  const abort = () => { aborting ??= transport.abort(spec).catch(() => undefined); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    checkAttachmentUploadActive(signal);
    const wasStarted = context.started;
    const state = validate(await (wasStarted ? transport.status(spec) : transport.begin(spec)));
    context.started = true;
    checkAttachmentUploadActive(signal);
    let confirmed = state.received;
    input.onProgress?.(confirmed, spec.size);
    if (state.state === 'committed') return state.workspacePath;
    noteAttachmentTransferPhase(input, wasStarted, confirmed);
    let offset = confirmed;
    while (offset < spec.size) {
      checkAttachmentUploadActive(signal);
      const batch: Promise<AttachmentChunkResult>[] = [];
      let preparationFailure: { error: unknown } | undefined;
      try {
        // Two ordered requests can cross one RTT together; the receiver serializes each upload.
        for (let count = 0; count < 2 && offset < spec.size; count++) {
          const start = offset, end = Math.min(spec.size, start + state.chunkBytes);
          const bytes = await source.slice(start, end).arrayBuffer();
          checkAttachmentUploadActive(signal);
          const chunkSha256 = await attachmentSha256(bytes);
          const binary = uploadBlockBinary(bytes);
          const request = transport.write({ ...spec, offset: start, data: btoa(binary), chunkSha256 }).then(reply => {
            const ack = validate(reply);
            if (ack.received < end) throw new Error('The remote host did not acknowledge the attachment block');
            confirmed = Math.max(confirmed, ack.received);
            noteAttachmentUploadProgress(input, signal, confirmed, spec);
          });
          // 请求一发出就接住拒绝；下一段准备失败也必须等待已有请求收口。
          batch.push(request.then(() => ({ status: 'fulfilled', value: undefined } as const), (reason: unknown) => ({ status: 'rejected', reason } as const)));
          offset = end;
        }
      } catch (error) { preparationFailure = { error }; }
      const settled = await Promise.all(batch);
      checkAttachmentChunkResults(settled, preparationFailure);
    }
    checkAttachmentUploadActive(signal);
    input.onPhase?.('confirming');
    const committed = validate(await transport.commit(spec));
    checkAttachmentUploadActive(signal);
    return requireCommittedAttachment(committed, spec);
  } catch (error) {
    if (signal?.aborted) { context.restartRequired = true; abort(); await aborting; }
    noteLostAttachmentUpload(context, error);
    throw error;
  } finally { signal?.removeEventListener('abort', abort); }
}
