import { fileBlob } from '@gugu/core/shared/fileResolver';
import { APP_FILE_MAX_BYTES } from '@shared/extensions/app-runtime-protocol';
import { sessionAppPageFileRefs, type SessionAppPageFilePayload } from '@shared/extensions/session-app-page-files';
import type { BridgeCaller } from './extension-bridge';
import type { DesktopFilePage } from './app-files';

/** `live`: a live text file, whose content now is its text. `updatedAt`: the stamp of its content when it was read. */
type SessionFileMetadata = { id: string; chat: string; name: string; contentType: string; updatedAt: string | null; size: number | null; live?: boolean };
type SessionFileSource = {
  metadata(page: DesktopFilePage, ref: { id: string; chat: string }): Promise<SessionFileMetadata>;
  /** The file as it is now: a live text file's text, a stored file's bytes. */
  content(page: DesktopFilePage, ref: { id: string; chat: string }): Promise<{ text: string } | { bytes: ArrayBuffer }>;
};
const refuse = (code: 'denied' | 'invalid' | 'too-large' | 'content-changed' | 'unavailable', message: string) => Object.assign(new Error(message), { code });

/** Stop waiting promptly; late service replies are observed but never published to the App. */
function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    work.then(value => { signal.removeEventListener('abort', abort); if (signal.aborted) reject(signal.reason); else resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) abort();
  });
}

/**
 * Reads only files the host handed this exact live call. Broader App file grants never substitute for that proof. Each
 * file is read as it is now; its content is published only if it did not change while it was read (its `updatedAt`).
 */
export async function readSessionFilePayloads(caller: BridgeCaller, refs: unknown, signal: AbortSignal,
  source: SessionFileSource): Promise<SessionAppPageFilePayload[]> {
  signal.throwIfAborted();
  if (caller.kind !== 'program' || !caller.callingSession || !caller.callingAgent || !caller.signal) {
    throw refuse('denied', 'File payloads need a current agent task call and its handed file cards');
  }
  const given = sessionAppPageFileRefs(refs);
  const authorized: { page: DesktopFilePage; ref: { id: string; chat: string } }[] = [];
  for (const file of given) {
    signal.throwIfAborted();
    const page = await cancellable(Promise.resolve(caller.filePage({ ref: { id: file.itemId } })), signal);
    const handed = page.handed;
    if (!handed || !('chat' in handed) || typeof handed.chat !== 'string' || handed.id.toLowerCase() !== file.itemId.toLowerCase()
      || page.asAgent !== caller.callingAgent || page.pageId !== caller.pageId || page.extensionId !== caller.extensionId
      || !page.callId || page.signal !== caller.signal) throw refuse('denied', 'This file card was not handed to this call');
    authorized.push({ page: { ...page, signal }, ref: { id: handed.id, chat: handed.chat } });
  }
  // All per-call grants pass before the first metadata/content request. All sizes pass before any content read.
  const ready: { page: DesktopFilePage; ref: { id: string; chat: string }; metadata: SessionFileMetadata & { updatedAt: string } }[] = [];
  let total = 0;
  for (const file of authorized) {
    signal.throwIfAborted();
    const metadata = await cancellable(source.metadata(file.page, file.ref), signal);
    if (metadata.id.toLowerCase() !== file.ref.id.toLowerCase() || metadata.chat !== file.ref.chat) throw refuse('denied', 'The file reference changed scope');
    if (!metadata.updatedAt) throw refuse('unavailable', 'The file has no content stamp');
    if (metadata.size === null || !Number.isSafeInteger(metadata.size) || metadata.size < 0) throw refuse('unavailable', 'The file has no verified upload size');
    total += metadata.size;
    if (total > APP_FILE_MAX_BYTES) throw refuse('too-large', 'File payloads exceed the 25 MiB combined limit');
    ready.push({ ...file, metadata: { ...metadata, updatedAt: metadata.updatedAt } });
  }
  const payloads: SessionAppPageFilePayload[] = [];
  let actual = 0;
  for (const file of ready) {
    signal.throwIfAborted();
    const content = await cancellable(source.content(file.page, file.ref), signal);
    const size = 'text' in content ? Buffer.byteLength(content.text, 'utf8') : content.bytes.byteLength;
    actual += size;
    if (actual > APP_FILE_MAX_BYTES) throw refuse('too-large', 'File payloads exceed the 25 MiB combined limit');
    // A live text file's size is what was just read; a stored file's bytes are its listed size.
    if (!file.metadata.live && size !== file.metadata.size) throw refuse('content-changed', 'The file changed while preparing its payload');
    const bytes = 'text' in content ? new TextEncoder().encode(content.text).buffer : content.bytes.slice(0);
    payloads.push({ name: file.metadata.name, mimeType: file.metadata.contentType, bytes, updatedAt: file.metadata.updatedAt });
  }
  // Recheck the file door before publishing the batch, including loss of membership during a download: the same file, the
  // same content (its stamp), or nothing goes.
  for (const file of ready) {
    const current = await cancellable(source.metadata(file.page, file.ref), signal);
    for (const key of ['id', 'chat', 'name', 'contentType', 'updatedAt', 'size'] as const) {
      if (current[key] !== file.metadata[key]) throw refuse('content-changed', 'The file changed while preparing its payload');
    }
  }
  signal.throwIfAborted();
  return payloads;
}

/** Existing file authority and verified file transport; no filesystem path or driver in this adapter. */
export async function sessionFilePayloadSource(): Promise<SessionFileSource> {
  const files = await import('./app-files');
  return {
    metadata: (page, ref) => files.appFilePayloadMetadata(page, { ref }),
    content: async (page, ref) => {
      const now = await files.appFileNow(page, { ref });
      if (now.kind === 'text') return { text: now.text };
      try { return { bytes: await (await fileBlob(now.file)).arrayBuffer() }; }
      finally { await now.file.dispose(); }
    },
  };
}
