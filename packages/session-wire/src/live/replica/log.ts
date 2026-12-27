import { byteLength } from '../log/utf8';
import { Emitter, type Unsubscribe } from '@gugu/session-shared';
import type { LiveLogClientHandle } from '../../api/client';
import type { WireInstrumentation } from '../../observability';
import { LiveLog, LiveLogClient, type LiveLogOptions } from '../log';
import type { LiveLogSnapshotData, LiveSnapshot, LiveSource, LiveUpdate } from '../protocol';
import { detachSettled, releaseOnFailedReady } from './release';

export interface LogSink {
  reset(data: LiveLogSnapshotData): void;
  append(chunk: string): void;
}

export interface LogStore extends LogSink {
  text(): string;
}

export type ReplicaLogOptions = LiveLogOptions & {
  instrumentation?: WireInstrumentation;
  store?: LogSink;
};

export class ReplicaLog implements LiveSource {
  readonly ready: Promise<void>;

  private local: LiveLog | undefined;
  private readonly client: LiveLogClient;
  private readonly appendEmitter = new Emitter<string>();
  private readonly detachPromise: Promise<Unsubscribe>;
  private writtenOffset = 0;
  private disposed = false;

  constructor(
    private readonly handle: ReturnType<LiveLogClientHandle['handle']>,
    private readonly options: ReplicaLogOptions = {}
  ) {
    if (!options.store) this.local = new LiveLog(options);
    this.client = new LiveLogClient({
      refetchSnapshot: () => handle.snapshot(),
      onReset: (data) => this.reset(data),
      onAppend: (chunk) => this.append(chunk),
      instrumentation: options.instrumentation,
      topic: handle.topic,
    });
    this.ready = releaseOnFailedReady(
      handle.snapshot().then((snapshot) => this.client.seed(snapshot)),
      () => this.dispose()
    );
    this.detachPromise = handle.attach((update) => this.client.applyUpdate(update), {
      onReattach: () => void this.client.refresh(),
    });
  }

  text(): string {
    const readable = asReadableLogStore(this.options.store);
    if (readable) return readable.text();
    if (this.local) return this.local.snapshot().data.text;
    throw new Error('ReplicaLog is backed by a write-only LogSink');
  }

  onAppend(cb: (chunk: string) => void): Unsubscribe {
    return this.appendEmitter.subscribe(cb);
  }

  async snapshot(): Promise<LiveSnapshot<LiveLogSnapshotData>> {
    await this.ready;
    return this.localSource().snapshot();
  }

  subscribe(cb: (update: LiveUpdate) => void): Unsubscribe {
    return this.localSource().subscribe(cb);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.appendEmitter.clear();
    await detachSettled(this.detachPromise);
  }

  private reset(data: LiveLogSnapshotData): void {
    this.options.store?.reset(data);
    this.local?.reseed(data);
    this.writtenOffset = data.baseOffset + byteLength(data.text);
  }

  private append(chunk: string): void {
    this.options.store?.append(chunk);
    this.local?.append(chunk);
    this.writtenOffset += byteLength(chunk);
    this.appendEmitter.emit(chunk);
  }

  private localSource(): LiveLog {
    if (!this.local) {
      const readable = asReadableLogStore(this.options.store);
      const text = readable?.text() ?? '';
      const bytes = byteLength(text);
      const baseOffset = this.writtenOffset >= bytes ? this.writtenOffset - bytes : 0;
      this.local = new LiveLog(this.options);
      this.local.reseed({
        baseOffset,
        text,
        truncated: true,
      });
    }
    return this.local;
  }
}

function asReadableLogStore(store: LogSink | undefined): LogStore | undefined {
  if (!store) return undefined;
  const candidate = store as Partial<LogStore>;
  return typeof candidate.text === 'function' ? (store as LogStore) : undefined;
}
