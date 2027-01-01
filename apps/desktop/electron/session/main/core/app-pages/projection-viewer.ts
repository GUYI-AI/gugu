import type { ProjectionFrame, ProjectionHostPacket, ProjectionVideoFrame, ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import type { ProjectionPresentation } from '@shared/extensions/projection-presentation';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import type { PictureStream } from './picture-stream';
import { pictureWindow } from './picture-window';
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

/**
 * What one viewer is sent: the pictures on their way to it and the newest one still waiting. A page on this computer has
 * one on its way at a time; one on another computer has as many as its link carries without queuing (@@@picture-window).
 * A picture is held back before it is encoded, never after: the video's next picture is built on it.
 */
export class ProjectionViewer {
  readonly abort = new AbortController();
  /** Sent, or being encoded, and not yet shown: oldest first. `at`: when it left. */
  private flight: Array<{ frame: ProjectionFrame; at: number }> = [];
  /** The last of `flight` is still being encoded. */
  private encoding = false;
  private pending: ProjectionFrame | null = null;
  private readonly window = pictureWindow();
  /** The picture the last video picture sent was of: the next one builds on it. */
  private chained = 0;
  private visible: ProjectionFrame | null = null;
  /** The decoration of the picture still waiting here: it goes out after that picture, never ahead of it. */
  private decoration: Extract<ProjectionHostPacket, { type: 'presentation' }> | null = null;
  /** The decoration of the picture being encoded: it goes out right after it. */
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
    this.pending = frame;
    this.pump();
  }

  private get room(): number { return this.connection.transport === 'device' ? this.window.size : 1; }

  private pump(): void {
    const frame = this.pending;
    if (!frame || this.encoding || this.flight.length >= this.room) return;
    this.pending = null;
    this.transmit(frame);
  }

  private transmit(frame: ProjectionFrame): void {
    const sent = { frame, at: performance.now() };
    this.flight.push(sent);
    // One for a picture that was replaced before its turn goes with it.
    this.following = this.decoration?.presentation?.frame.sequence === frame.sequence ? this.decoration : null;
    this.decoration = null;
    if (this.connection.transport === 'local') return this.deliver(frame);
    this.encoding = true;
    void this.connection.video.encode(frame).then(encoded => {
      this.encoding = false;
      if (this.abort.signal.aborted) return;
      sent.at = performance.now();
      const follows = this.chained;
      this.chained = frame.sequence;
      this.deliver({ ...frame, mime: 'video/h264', ...encoded, follows });
      this.pump();
    }).catch((error: unknown) => {
      // A viewer that closed took its stream with it, and maybe the encoder's document.
      if (this.abort.signal.aborted) return;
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
    if (of !== undefined && this.encoding && of === this.flight.at(-1)?.frame.sequence) { this.following = packet; return; }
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
    const index = this.flight.findIndex(entry => entry.frame.sequence === packet.frame);
    if (index < 0) {
      // Several on their way to another computer: a later picture's ACK can arrive first, and it covers this one.
      if (this.connection.transport === 'device' && this.visible && packet.frame <= this.visible.sequence) return;
      throw new Error('Stale projection frame');
    }
    const full = this.flight.length >= this.room;
    const shown = this.flight[index]!;
    this.flight.splice(0, index + 1);
    this.visible = shown.frame;
    this.window.shown(shown.at, full);
    this.post({ type: 'state', generation: this.generation, state: 'live' });
    this.pump();
    if (this.connection.transport === 'device' && !this.flight.length && this.settled !== shown.frame) {
      this.settle = setTimeout(() => {
        if (this.flight.length) return;
        this.settled = shown.frame;
        this.transmit(shown.frame);
      }, PROJECTION_SETTLE_MS);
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
    this.flight = [];
    this.pending = this.visible = this.settled = null;
    if (this.connection.transport === 'device') this.connection.video.close();
    this.gone(this);
    try { this.connection.send({ type: 'state', generation: this.generation, state: 'closed', reason }); }
    catch { /* A lost connection has no recipient for its final state. */ }
  }
}
