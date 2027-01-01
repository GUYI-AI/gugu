import type { ProjectionFrame, ProjectionHostPacket, ProjectionVideoFrame, ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import type { ProjectionPresentation } from '@shared/extensions/projection-presentation';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import type { PictureStream } from './picture-stream';
import { log } from '@main/lib/logger';

/** A host-owned connection. App arguments must never choose its scope or transport. */
export type ProjectionConnection = {
  /** Opt in before any new packet type is sent to an older viewer. */
  presentation?: boolean;
  /** Internal canonical resource identity, supplied by the source registry. */
  sourceId?: string;
  send(packet: ProjectionHostPacket): void;
  onClose(close: () => void): () => void;
} & (
  /** A page on this computer: it is sent the source's pictures as they are. */
  | { transport: 'local' }
  /** A page on another of the person's computers (projection-remote-host.ts): it is sent them as video. */
  | { transport: 'device'; video: PictureStream }
);

/** How long a picture stands before video is sent it once more, to sharpen it. */
export const PROJECTION_SETTLE_MS = 250;

/** What one viewer is sent: one outstanding picture and its newest replacement. */
export class ProjectionViewer {
  readonly abort = new AbortController();
  private sent: ProjectionFrame | null = null;
  /** `sent` is still being encoded. */
  private encoding = false;
  private pending: ProjectionFrame | null = null;
  private visible: ProjectionFrame | null = null;
  /** The decoration of the picture still waiting here: it goes out after that picture, never ahead of it. */
  private decoration: Extract<ProjectionHostPacket, { type: 'presentation' }> | null = null;
  /** The decoration of `sent` while that is still being encoded: it goes out right after it. */
  private following: Extract<ProjectionHostPacket, { type: 'presentation' }> | null = null;
  private inputSequence = 0;
  /**
   * @@@still-picture-sharpens - A video encoder spends little on a picture while it changes; a page that then stands still
   * paints nothing more, and the last picture would stay soft. The same still encoded once more brings it to full detail.
   */
  private settle: ReturnType<typeof setTimeout> | undefined;
  private settled: ProjectionFrame | null = null;
  private turn = 0;
  private off: () => void = () => {};

  constructor(readonly generation: string, private readonly baseline: number, readonly connection: ProjectionConnection,
    private readonly gone: (viewer: ProjectionViewer) => void) {
    this.post({ type: 'state', generation, state: 'connecting' });
    const off = connection.onClose(() => this.close('Connection closed'));
    if (this.abort.signal.aborted) off();
    else this.off = off;
  }

  /** This viewer's name to its source while it drives: a new one each time it lets go, as after a new connection. */
  get driver(): string { return this.turn ? `${this.generation}:${this.turn}` : this.generation; }

  /** The name this viewer acts under, checked against the connection a packet was sent on. */
  named(generation: string): string {
    this.abort.signal.throwIfAborted();
    if (generation !== this.generation) throw new Error('Stale projection input');
    return this.driver;
  }

  /** Returns the name whose held input the source must release. The pictures go on. */
  letGo(generation: string): string {
    const was = this.named(generation);
    this.turn += 1;
    return was;
  }

  private post(packet: ProjectionHostPacket): void {
    if (this.abort.signal.aborted) return;
    try { this.connection.send(packet.type === 'state' && this.connection.presentation
      ? { ...packet, sourceId: this.connection.sourceId } : packet); }
    catch { this.close('Connection closed'); }
  }

  publish(frame: ProjectionFrame): void {
    if (this.abort.signal.aborted || frame.sequence <= this.baseline) return;
    clearTimeout(this.settle);
    // Paced before encoding: an encoded picture is never dropped, the next one builds on it.
    if (this.sent) { this.pending = frame; return; }
    this.transmit(frame);
  }

  private transmit(frame: ProjectionFrame): void {
    this.sent = frame;
    // One for a picture that was replaced before its turn goes with it.
    this.following = this.decoration?.presentation?.frame.sequence === frame.sequence ? this.decoration : null;
    this.decoration = null;
    if (this.connection.transport === 'local') return this.deliver(frame);
    this.encoding = true;
    void this.connection.video.encode(frame).then(encoded => {
      this.encoding = false;
      if (!this.abort.signal.aborted) this.deliver({ ...frame, mime: 'video/h264', ...encoded });
    }).catch((error: unknown) => {
      log.warn('A watched picture was not encoded', { error: String(error) });
      this.close('The computer being watched could not encode its picture');
    });
  }

  private deliver(frame: ProjectionFrame | ProjectionVideoFrame): void {
    this.post({ type: 'frame', generation: this.generation, frame });
    const held = this.following;
    this.following = null;
    if (held) this.post(held);
  }

  /**
   * The viewer keeps a picture's decoration only until one for a later picture arrives: told of pictures it is never
   * sent, it would show none. A cleared one (`null`) is said at once.
   */
  present(sourceId: string, revision: number, presentation: ProjectionPresentation | null): void {
    if (!this.connection.presentation) return;
    const packet = { type: 'presentation' as const, sourceId, generation: this.generation, revision, presentation };
    const of = presentation?.frame.sequence;
    // A decoration goes after its picture: the one still being encoded, or the one waiting its turn.
    if (of !== undefined && this.encoding && of === this.sent?.sequence) { this.following = packet; return; }
    const waits = of !== undefined && of === this.pending?.sequence;
    this.decoration = waits ? packet : null;
    if (!presentation) this.following = null;
    if (!waits) this.post(packet);
  }

  ask(ask: ProjectionAsk | null): void {
    if (this.connection.presentation) this.post({ type: 'ask', generation: this.generation, ask });
  }

  ack(packet: Extract<ProjectionViewerPacket, { type: 'ack' }>): void {
    this.abort.signal.throwIfAborted();
    // Sent to the connection this one replaced under the same watch, and still on its way: nothing is left to acknowledge.
    if (packet.generation !== this.generation) return;
    if (packet.frame !== this.sent?.sequence) throw new Error('Stale projection frame');
    this.visible = this.sent;
    this.sent = null;
    this.post({ type: 'state', generation: this.generation, state: 'live' });
    const pending = this.pending;
    this.pending = null;
    if (pending) return this.publish(pending);
    const shown = this.visible!;
    if (this.connection.transport === 'device' && this.settled !== shown) {
      this.settle = setTimeout(() => { if (!this.sent) { this.settled = shown; this.transmit(shown); } }, PROJECTION_SETTLE_MS);
    }
  }

  /**
   * Input acts on the picture shown now: one the person saw a moment ago may already be replaced, and screencast viewers
   * (DevTools, steel-browser) send input without waiting for a picture. Only another connection's input is refused.
   */
  admit(packet: Extract<ProjectionViewerPacket, { type: 'input' }>): ProjectionFrame {
    this.abort.signal.throwIfAborted();
    if (packet.generation !== this.generation || !this.visible || packet.frame > this.visible.sequence) throw new Error('Stale projection input');
    if (packet.sequence <= this.inputSequence) throw new Error('Stale projection input');
    this.inputSequence = packet.sequence;
    return this.visible;
  }

  close(reason: string): void {
    if (this.abort.signal.aborted) return;
    this.abort.abort(new Error(reason));
    this.off();
    clearTimeout(this.settle);
    this.sent = this.pending = this.visible = this.settled = null;
    if (this.connection.transport === 'device') this.connection.video.close();
    this.gone(this);
    try { this.connection.send({ type: 'state', generation: this.generation, state: 'closed', reason }); }
    catch { /* A lost connection has no recipient for its final state. */ }
  }
}
