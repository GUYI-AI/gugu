import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import type { AppFileEntry } from '@shared/extensions/app-runtime-protocol';
import { guguError, type GuguHost } from './host';
import type { FileInternals } from './open-file';
import { base64ToBytes, bytesToBase64 } from '@shared/lib/base64';
import { internals, liveObject } from './open-file-internals';

/** `f.snapshot()`'s answers → the replica and the Yjs snapshot taken with them (opaque to the App). */
export const snapshots = new WeakMap<object, { doc: Y.Doc; snapshot: Y.Snapshot }>();

/** A local read-only text view over file bytes or authorized document text, with no live connection. */
export class StoredTextSnapshot {
  readonly type = 'text' as const;
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText('content');
  readonly awareness = new Awareness(this.doc);
  private closed = false;

  constructor(private readonly host: GuguHost, private readonly entry: AppFileEntry,
    content: string, private readonly exact: boolean) {
    if (content) this.text.insert(0, content);
  }

  content(): Y.Text {
    return this.text;
  }

  /** Stored bytes never swap under a binding. */
  onSwap(): () => void {
    return () => undefined;
  }

  internalsForBinding(): FileInternals {
    const noop = () => () => undefined;
    return {
      doc: this.doc,
      text: this.text,
      awareness: this.awareness,
      readOnly: true,
      onSwap: noop,
      holdRemote: noop,
      inspectRemote: noop,
      keyboardSession: false,
    };
  }

  warn(message: string): void {
    void this.host.reportError(message);
  }

  private writable(): never {
    if (this.closed) throw guguError('failed', `${this.entry.name} was closed here; open it again with gugu.files.open(…)`);
    throw guguError('read-only', `${this.entry.name} is stored text and can only be read here`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.awareness.destroy();
    this.doc.destroy();
  }

  handle(blob: Blob, reason: 'stored-bytes' | 'no-live-documents' = 'stored-bytes'): object {
    const file = liveObject({
      entry: { get: () => ({ ...this.entry }) },
      readOnly: { value: true },
      readOnlyReason: { value: reason },
      exact: { value: this.exact },
      status: { get: () => (this.closed ? 'gone' : 'online') },
      saved: { value: true },
      onChange: { value: () => () => false },
      onStatus: { value: () => () => false },
      onRefused: { value: () => () => false },
      presence: { value: Object.freeze(liveObject({
        self: { get: () => ({ id: '', userId: '', name: '', color: '', state: null }) },
        others: { get: () => [] },
        set: { value: () => this.writable() },
        onChange: { value: () => () => false },
      })) },
      close: { value: () => this.close() },
      text: { get: () => this.text.toString() },
      length: { get: () => this.text.length },
      insert: { value: () => this.writable() },
      delete: { value: () => this.writable() },
      edit: { value: () => this.writable() },
      snapshot: { value: () => {
        if (this.closed) throw guguError('failed', `${this.entry.name} was closed here; open it again with gugu.files.open(…)`);
        const taken = Object.freeze({ text: this.text.toString() });
        snapshots.set(taken, { doc: this.doc, snapshot: Y.snapshot(this.doc) });
        return taken;
      } },
      applyFrom: { value: () => this.writable() },
      anchor: { value: (index: number, assoc: -1 | 1 = 1) => {
        if (!Number.isInteger(index) || index < 0 || index > this.text.length) throw guguError('invalid', `index ${index} is outside 0…${this.text.length}`);
        const position = Y.createRelativePositionFromTypeIndex(this.text, index, assoc < 0 ? -1 : 0);
        return `stored:${bytesToBase64(Y.encodeRelativePosition(position))}`;
      } },
      resolve: { value: (anchor: string) => {
        if (typeof anchor !== 'string' || !anchor.startsWith('stored:')) return null;
        try {
          const position = Y.decodeRelativePosition(base64ToBytes(anchor.slice('stored:'.length)));
          const absolute = Y.createAbsolutePositionFromRelativePosition(position, this.doc);
          return absolute && absolute.type === this.text ? absolute.index : null;
        } catch {
          return null;
        }
      } },
      blob: { value: async () => blob },
      bytes: { value: async () => new Uint8Array(await blob.arrayBuffer()) },
      read: { value: async (offset = 0, length = Infinity) => new Uint8Array(await blob.slice(offset, length === Infinity ? undefined : offset + length).arrayBuffer()) },
      size: { get: () => blob.size },
      type: { value: 'text' },
    });
    internals.set(file, this);
    return Object.freeze(file);
  }
}

export function storedTextFile(host: GuguHost, entry: AppFileEntry, read: { text: string; exact: boolean }, bytes: ArrayBuffer): object {
  return new StoredTextSnapshot(host, entry, read.text, read.exact).handle(new Blob([bytes], { type: entry.contentType }));
}
