import type { ProjectionFrame, ProjectionHostPacket, ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import type { ProjectionPresentation } from '@shared/extensions/projection-presentation';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import type { PictureSender, PictureViewerLink } from './picture-sender';
import type { PeerServers } from './picture-ice';

/** A host-owned connection. App arguments must never choose its scope or transport. */
import { log } from '@main/lib/logger';
import type { ProjectionRelay } from '@shared/extensions/projection-remote-rpc';

export interface ProjectionConnection {
  /** local: a page on this computer; device: a page on another of the person's computers (projection-remote-host.ts). */
  transport: 'local' | 'device';
  /** The viewer watches over its SSH link: the relay that link forwards (projection-remote-rpc.ts). */
  relay?: ProjectionRelay | null;
  /** Opt in before any new packet type is sent to an older viewer. */
  presentation?: boolean;
  /** Internal canonical resource identity, supplied by the source registry. */
  sourceId?: string;
  send(packet: ProjectionHostPacket): void;
  onClose(close: () => void): () => void;
}

/** One viewer of a source: its video connection, and which picture its input may name. */
export class ProjectionViewer {
  readonly abort = new AbortController();
  /** The latest frames drawn into its video, and the newest one it is known to have shown. */
  private readonly drawn = new Map<number, ProjectionFrame>();
  private visible: ProjectionFrame | null = null;
  private inputSequence = 0;
  private turn = 0;
  private off: () => void = () => {};
  private link: Promise<PictureViewerLink | null> = Promise.resolve(null);

  constructor(readonly generation: string, private readonly baseline: number, readonly connection: ProjectionConnection,
    private readonly gone: (viewer: ProjectionViewer) => void) {
    this.post({ type: 'state', generation, state: 'connecting' });
    const off = connection.onClose(() => this.close('Connection closed'));
    if (this.abort.signal.aborted) off();
    else this.off = off;
  }

  /** Open this viewer's connection to the source's video. */
  join(sender: PictureSender, source: string, servers: Promise<PeerServers>, shown: () => void): void {
    const generation = this.generation;
    let iceServers: RTCIceServer[] = [];
    this.link = servers.then(found => (iceServers = found.viewer, sender.join(source, generation, found.source, event => {
      // After the offer it belongs to: a browser can find a candidate before the offer is handed back.
      if ('candidate' in event) void this.link.then(link => { if (link) this.post({ type: 'peer', generation, candidate: event.candidate as { candidate: string } }); });
      else if ('shown' in event) {
        if (this.abort.signal.aborted) return;
        const seen = this.drawn.get(event.shown);
        if (seen && seen.sequence > (this.visible?.sequence ?? 0)) this.visible = seen;
        shown();
      }
      // Every connection is recorded: how often video goes direct, over the relay, or not at all.
      else if ('route' in event) log.info('Picture video connected', { route: event.route, viewer: this.connection.transport, overSsh: !!this.connection.relay });
      else {
        log.warn('Picture video failed', { viewer: this.connection.transport, overSsh: !!this.connection.relay });
        this.close('The picture connection failed');
      }
    }))).then(link => {
      if (this.abort.signal.aborted) { link.leave(); return null; }
      this.post({ type: 'peer', generation, offer: link.offer, iceServers });
      return link;
    }).catch((error: unknown) => {
      this.close(error instanceof Error ? error.message : String(error));
      return null;
    });
  }

  async peer(packet: Extract<ProjectionViewerPacket, { type: 'peer' }>): Promise<void> {
    this.abort.signal.throwIfAborted();
    // Sent to the connection this one replaced under the same watch, and still on its way.
    if (packet.generation !== this.generation) return;
    const link = await this.link;
    if (!link || this.abort.signal.aborted) return;
    if ('answer' in packet) await link.answer(packet.answer);
    else await link.ice(packet.candidate);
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

  /** This frame is on its way to the viewer: input may name it. */
  publish(frame: ProjectionFrame): void {
    if (this.abort.signal.aborted || frame.sequence <= this.baseline) return;
    this.drawn.set(frame.sequence, frame);
    if (this.drawn.size > 64) this.drawn.delete(this.drawn.keys().next().value!);
  }

  present(sourceId: string, revision: number, presentation: ProjectionPresentation | null): void {
    if (!this.connection.presentation) return;
    this.post({ type: 'presentation', sourceId, generation: this.generation, revision, presentation });
  }

  ask(ask: ProjectionAsk | null): void {
    if (this.connection.presentation) this.post({ type: 'ask', generation: this.generation, ask });
  }

  /**
   * Input acts on the picture shown now: one the person saw a moment ago may already be replaced, and screencast viewers
   * (DevTools, steel-browser) send input without waiting for a picture. Only another connection's input is refused.
   */
  admit(packet: Extract<ProjectionViewerPacket, { type: 'input' }>): ProjectionFrame {
    this.abort.signal.throwIfAborted();
    // The newest picture known to be before the person: the one the input names, unless a later one was shown already.
    const seen = this.visible && this.visible.sequence >= packet.frame ? this.visible : this.drawn.get(packet.frame);
    if (packet.generation !== this.generation || !seen) throw new Error('Stale projection input');
    if (packet.sequence <= this.inputSequence) throw new Error('Stale projection input');
    this.inputSequence = packet.sequence;
    this.visible = seen;
    return seen;
  }

  close(reason: string): void {
    if (this.abort.signal.aborted) return;
    this.abort.abort(new Error(reason));
    this.off();
    this.visible = null;
    this.drawn.clear();
    void this.link.then(link => link?.leave(), () => {});
    this.gone(this);
    try { this.connection.send({ type: 'state', generation: this.generation, state: 'closed', reason }); }
    catch { /* A lost connection has no recipient for its final state. */ }
  }
}
