import { Emitter } from '@gugu/session-shared';
import type { Scope } from '@gugu/session-wire/util';
import type { WatchEvent } from '../api';
import type { WatchBackend, WatchKey, WatchOnError } from './backend';

/** One lease per reader, one replaceable backend stream per key. Only the current
 * opening may publish. Both a new opening and final release join the same close. */
export class WatchStream {
  readonly events = new Emitter<WatchEvent[]>();
  readonly resync = new Emitter<void>();
  readonly errors = new Emitter<unknown>();
  private active?: Scope;
  private closing?: Promise<void>;
  private opening: Promise<void>;
  private generation = 0;

  constructor(
    private readonly scope: Scope,
    private readonly key: WatchKey,
    private readonly backend: WatchBackend,
    private readonly beforeEvents: ((batch: WatchEvent[]) => void) | undefined,
    private readonly onError?: WatchOnError
  ) {
    scope.add(() => this.close());
    this.opening = this.open(++this.generation);
    void this.opening.catch(() => {}); // Observed by ready(), even when the reader releases first.
  }

  async ready(): Promise<void> {
    for (;;) {
      const opening = this.opening;
      await opening;
      if (this.scope.disposed) throw new Error('Watch released');
      if (this.backend.confirmReady) await this.backend.confirmReady(this.key);
      if (opening === this.opening) return;
    }
  }

  restart(): void {
    if (this.scope.disposed) return;
    const closed = this.close();
    const generation = ++this.generation;
    const opening = closed.then(() => this.open(generation));
    this.opening = opening;
    void opening.then(() => {
      if (opening === this.opening && !this.scope.disposed) this.resync.emit();
    }, error => this.report(generation, error));
  }

  private close(): Promise<void> {
    const active = this.active;
    this.active = undefined;
    if (active) this.closing = active.dispose();
    return this.closing ?? Promise.resolve();
  }

  private report(generation: number, error: unknown): void {
    if (this.scope.disposed || generation !== this.generation) return;
    this.onError?.('file watch failed for ' + this.key.root, error);
    this.errors.emit(error);
  }

  private async open(generation: number): Promise<void> {
    if (this.scope.disposed || generation !== this.generation) return;
    const stream = this.scope.child('stream');
    this.active = stream;
    const live = () => stream === this.active && !stream.disposed;
    try {
      await this.backend.subscribe(this.key, {
        events: batch => {
          if (!live()) return;
          this.beforeEvents?.(batch);
          this.events.emit(batch);
        },
        resync: () => { if (live()) this.resync.emit(); },
        restart: () => { if (live()) this.restart(); },
        // The worker owns readiness, including the interval between a delete
        // and a create. Keep its topic so the same readers can hear the recovery.
        fail: error => { if (live()) this.report(generation, error); },
      }, stream);
    } catch (error) {
      if (!live()) return;
      await this.close();
      throw error;
    }
  }
}
