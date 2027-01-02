import { randomUUID } from 'node:crypto';
import { ProjectionInputFailure } from './projection-input';
import { liveWindowSourcesChanged } from './live-window-source-changes';
import {
  projectionFrame, projectionViewerPacket, isProjectionRelease, PROJECTION_NOT_SENT,
  type ProjectionFrame, type ProjectionInput, type ProjectionInputOutcome,
} from '@shared/extensions/projection-protocol';
import type { ProjectionRelay } from '@shared/extensions/projection-remote-rpc';
import { openAppProgramAccess } from '../sessions/app-session-calls';
import { ProjectionViewer, type ProjectionConnection } from './projection-viewer';
import type { PictureSender } from './picture-sender';
import { peerServers, type PeerServers } from './picture-ice';
import { pictureSender } from './picture-sender-host';
import { anySignal } from '@gugu/core/shared/anySignal';
import { projectionAsk, type ProjectionAsk } from '@shared/extensions/projection-ask';
import { log } from '@main/lib/logger';
import { projectionPresentation, sameProjectionPicture, type ProjectionPresentation } from '@shared/extensions/projection-presentation';

/** Supplied by the invoking tool/page's host binding, never by an App's parameters. */
interface ProjectionPrincipal { extensionId: string; sessionId: string; projectId?: string }
export interface ProjectionSource {
  input(input: ProjectionInput, context: { frame: ProjectionFrame; signal: AbortSignal; viewer: string;
    /** Tells the viewer whose input this is, whoever acts by then; nothing waits on it. */
    tell(value: unknown): void }): Promise<ProjectionInputOutcome | void>;
  /** Release this viewer's held keys/buttons before another viewer's next input. */
  disconnect(viewer: string): Promise<void>;
  /** What the person chose to what `ask` asked them; `null`: nobody there will, and the source deals with it here. */
  answer?(id: string, choice: string | null): void | Promise<void>;
  /**
   * Capture again: a viewer has just connected, or has shown a picture and is waiting for the next. Never resend a
   * retained old picture. Viewers say what they showed, so this pace is theirs; the source may defer, not drop.
   */
  refresh(): void;
  /** Tear down capture/input immediately; called once, including App-wide revocation. */
  close(): void | Promise<void>;
  /**
   * `input` hands its commands to the driver in call order before it first waits (Chrome's pipe): the next input goes out
   * without waiting for this one's answer, as screencast viewers (DevTools, steel-browser, neko) send input.
   */
  ordered?: boolean;
}

type Resource = {
  principal: ProjectionPrincipal;
  source: ProjectionSource;
  controller: AbortController;
  release(): void;
  off(): void;
  sequence: number;
  picture: ProjectionFrame | null;
  presentationRevision: number;
  geometry: { width: number; height: number } | null;
  viewers: Set<ProjectionViewer>;
  /** Pictures being drawn into the video, and the newest one waiting for its turn. */
  drawing: number;
  waiting: ProjectionFrame | null;
  queue: Promise<void>;
  queued: number;
  disconnected: Set<string>;
  /** The viewer that last acted on the source; what it holds down is still down. */
  driver: string | null;
  /** Whose person last acted on the source, still connected: what the page asks goes to them, after they looked away too. */
  actor: ProjectionViewer | null;
  /** The dialog or menu that person has not answered. */
  asked: ProjectionAsk | null;
  closing?: Promise<void>;
};
/** Something a person does to a source, as against passing over it or letting go. */
const acts = (input: ProjectionInput) => input.kind === 'text' || input.kind === 'wheel'
  || (input.kind === 'pointer' || input.kind === 'key') && input.action === 'down';
const same = (a: ProjectionPrincipal, b: ProjectionPrincipal) => a.extensionId === b.extensionId && a.sessionId === b.sessionId;

/** Generic picture/input resources. This registry neither finds native windows nor implements a driver. */
export class AppProjections {
  private readonly resources = new Map<string, Resource>();

  constructor(private readonly authorize: (principal: ProjectionPrincipal) => void,
    private readonly pictures: PictureSender = pictureSender,
    private readonly iceServers: (relay?: ProjectionRelay | null) => Promise<PeerServers> = peerServers) {}

  /**
   * Draw the source's frames into its video, two on their way at most: a page that is slow to take them gets the newest,
   * never a backlog.
   */
  private draw(id: string, resource: Resource, frame: ProjectionFrame): void {
    if (!resource.viewers.size) return;
    if (resource.drawing >= 2) { resource.waiting = frame; return; }
    resource.drawing += 1;
    void this.pictures.draw(id, frame).then(() => {
      resource.drawing -= 1;
      if (resource.controller.signal.aborted) return;
      for (const viewer of resource.viewers) viewer.publish(frame);
      const waiting = resource.waiting;
      resource.waiting = null;
      if (waiting) this.draw(id, resource, waiting);
    }).catch((error: unknown) => {
      resource.drawing -= 1;
      log.warn('A picture could not be drawn into the video', { error: String(error) });
      for (const viewer of [...resource.viewers]) viewer.close('The picture could not be sent');
    });
  }

  open(principal: ProjectionPrincipal, source: ProjectionSource, parent?: AbortSignal): {
    id: string; publish(frame: unknown): void; present(value: unknown): void; close(): Promise<void>; isClosing(): boolean;
    /** Ask the person acting on this source; false when there is none to ask. `null` takes the question back. */
    ask(value: unknown): boolean;
  } {
    if (!principal.extensionId || !principal.sessionId) throw new Error('Projection needs an App and a session');
    this.authorize(principal);
    // Register before capture starts: revoking while startup is pending cannot leave an unowned resource.
    const access = openAppProgramAccess(principal.extensionId, parent);
    const controller = new AbortController();
    const id = randomUUID();
    const resource: Resource = {
      principal: { ...principal }, source, controller, release: access.release, off: () => {},
      driver: null, actor: null, asked: null, sequence: 0, picture: null, presentationRevision: 0,
      geometry: null, viewers: new Set(), drawing: 0, waiting: null, queue: Promise.resolve(), queued: 0, disconnected: new Set(),
    };
    const abort = () => { void this.close(id, resource).catch(() => undefined); };
    access.signal.addEventListener('abort', abort, { once: true });
    resource.off = () => access.signal.removeEventListener('abort', abort);
    this.resources.set(id, resource);
    liveWindowSourcesChanged(principal.sessionId);
    if (access.signal.aborted) {
      abort();
      access.signal.throwIfAborted();
    }
    return {
      id,
      isClosing: () => controller.signal.aborted,
      publish: (raw) => {
        this.authorize(resource.principal);
        resource.controller.signal.throwIfAborted();
        const frame = projectionFrame(raw);
        if (frame.sequence <= resource.sequence) throw new Error('Projection frame sequence must increase');
        resource.sequence = frame.sequence;
        resource.picture = frame;
        const changed = resource.geometry?.width !== frame.width || resource.geometry?.height !== frame.height;
        resource.geometry = { width: frame.width, height: frame.height };
        if (changed) liveWindowSourcesChanged(resource.principal.sessionId);
        this.draw(id, resource, frame);
      },
      present: (raw) => {
        this.authorize(resource.principal);
        resource.controller.signal.throwIfAborted();
        const presentation: ProjectionPresentation | null = projectionPresentation(raw);
        if (presentation && (!resource.picture || !sameProjectionPicture(resource.picture, presentation.frame))) {
          throw new Error('Presentation does not match the current source picture');
        }
        // A cleared target cannot be revived by a delayed decoration on its retained old frame.
        if (!presentation) resource.picture = null;
        const revision = ++resource.presentationRevision;
        for (const viewer of resource.viewers) viewer.present(id, revision, presentation);
      },
      ask: (raw) => {
        if (raw === null) {
          if (resource.asked) resource.actor?.ask(null);
          resource.asked = null;
          return false;
        }
        this.authorize(resource.principal);
        resource.controller.signal.throwIfAborted();
        const ask = projectionAsk(raw), to = resource.actor;
        if (!to?.connection.presentation) return false;
        // The rest are only told, and nothing waits on them.
        if (ask.kind === 'alert' || ask.kind === 'confirm' || ask.kind === 'leave' || ask.kind === 'menu') resource.asked = ask;
        to.ask(ask);
        return true;
      },
      close: () => this.close(id, resource),
    };
  }

  /** Trusted host metadata for one real session; not an App bridge verb or an enumeration grant. */
  describeSession(sessionId: string) {
    return [...this.resources.entries()].filter(([, resource]) => resource.principal.sessionId === sessionId).map(([id, resource]) => {
      this.authorize(resource.principal);
      resource.controller.signal.throwIfAborted();
      return { id, ...resource.principal, size: resource.geometry && { ...resource.geometry } };
    });
  }

  connect(principal: ProjectionPrincipal, id: string, connection: ProjectionConnection): {
    receive(packet: unknown): Promise<void>; close(reason?: string): void;
  } {
    this.authorize(principal);
    principal = { ...principal };
    if (connection.transport !== 'local' && connection.transport !== 'device') throw new Error('Unknown projection transport');
    const resource = this.resources.get(id);
    if (!resource || !same(principal, resource.principal)) throw new Error('Projection is not in this App session');
    resource.controller.signal.throwIfAborted();
    const drain = async () => {
      while (resource.disconnected.size) {
        const [generation] = resource.disconnected;
        resource.disconnected.delete(generation!);
        if (resource.driver === generation) resource.driver = null;
        try { await resource.source.disconnect(generation!); }
        catch (error) { void this.close(id, resource).catch(() => undefined); throw error; }
      }
    };
    // Behind the inputs already admitted: what a viewer sent before letting go is still sent under that name.
    const release = (driver: string) => {
      resource.disconnected.add(driver);
      const released = resource.queue.then(drain);
      resource.queue = released.catch(() => { void this.close(id, resource).catch(() => undefined); });
      return released;
    };
    /**
     * @@@control-follows-the-last-act - No viewer is ever refused because another one has the source: a person who walked
     * away, or whose connection died without a word, cannot be told apart from one who is still there. Whoever acts takes
     * it, after whatever the last one still holds is let go. Runs in the queue, behind what was already admitted.
     */
    const take = async (driver: string) => {
      if (resource.actor !== viewer) {
        const asked = resource.asked;
        if (asked) resource.actor?.ask(null);
        resource.actor = viewer;
        // A menu belongs to the press that opened it; a dialog the page still waits on moves with the control.
        if (asked?.kind === 'menu') answer(asked.id, null);
        else if (asked) viewer.ask(asked);
      }
      if (resource.driver && resource.driver !== driver) {
        resource.disconnected.add(resource.driver);
        // An ordered source has the release in hand before the next input, and a busy page answering late holds nothing.
        const released = drain();
        if (resource.source.ordered) void released.catch(() => undefined);
        else await released;
      }
      resource.driver = driver;
    };
    const answer = (id: string, choice: string | null) => {
      resource.asked = null;
      void Promise.resolve(resource.source.answer?.(id, choice))
        .catch((error: unknown) => log.warn('A page question was not answered', { error: String(error) }));
    };
    const viewer = new ProjectionViewer(randomUUID(), resource.sequence, { ...connection, sourceId: id }, (gone) => {
      resource.viewers.delete(gone);
      // With nobody watching the video holds no picture: the next viewer never sees an old one.
      if (!resource.viewers.size) { resource.waiting = null; this.pictures.end(id); }
      if (resource.actor === gone) {
        resource.actor = null;
        if (resource.asked) answer(resource.asked.id, null);
      }
      void release(gone.driver);
    });
    if (!viewer.abort.signal.aborted) {
      resource.viewers.add(viewer);
      // Someone is still looking: a picture that stops changing goes stale, and its source refuses input on it.
      // A page on this computer connects to itself; another computer needs the account's connection servers.
      viewer.join(this.pictures, id, connection.transport === 'local' ? Promise.resolve({ source: [], viewer: [] }) : this.iceServers(connection.relay), () => { if (!resource.controller.signal.aborted) resource.source.refresh(); });
    }
    try { resource.source.refresh(); }
    catch { viewer.close('Capture failed'); throw new Error('Projection capture failed'); }
    return {
      receive: async (raw) => {
        this.authorize(principal);
        resource.controller.signal.throwIfAborted();
        const packet = projectionViewerPacket(raw);
        if (packet.type === 'peer') return viewer.peer(packet);
        if (packet.type === 'release') return release(viewer.letGo(packet.generation));
        if (packet.type === 'answer') {
          viewer.named(packet.generation);
          // Answered elsewhere, or moved to who acts now, while this answer was on its way: nothing is left to do.
          if (resource.actor !== viewer || resource.asked?.id !== packet.id) return;
          viewer.ask(null);
          return answer(packet.id, packet.choice);
        }
        if (packet.type === 'compose') {
          const driver = viewer.named(packet.generation);
          const taken = resource.queue.then(() => take(driver));
          resource.queue = taken.catch(() => undefined);
          return taken;
        }
        const releasesThisViewer = () => isProjectionRelease(packet.input)
          && packet.generation === viewer.generation && !viewer.abort.signal.aborted;
        const releaseBarrier = async (): Promise<never> => {
          viewer.close('Projection input release barrier');
          await resource.queue;
          throw new ProjectionInputFailure('Projection input generation reset after release barrier', true);
        };
        // An ordered source hands input on at once: nothing waits behind it, so nothing is bounded or thrown away.
        if (!resource.source.ordered && resource.queued >= 64) {
          if (releasesThisViewer()) {
            // No extra queue capacity: cancel the old generation and await its
            // disconnect barrier, which releases all native keys and buttons.
            return releaseBarrier();
          }
          throw new Error('Projection input queue is full');
        }
        let frame: ProjectionFrame;
        try { frame = viewer.admit(packet); }
        catch (error) {
          if (releasesThisViewer()) return releaseBarrier();
          throw error;
        }
        const driver = viewer.driver;
        const signal = anySignal([viewer.abort.signal, resource.controller.signal]);
        let started = false;
        resource.queued += 1;
        const dispatched = resource.queue.then(async () => {
          signal.throwIfAborted();
          await drain();
          signal.throwIfAborted();
          this.authorize(principal);
          if ((packet.input.kind === 'pointer' || packet.input.kind === 'wheel')
            && (frame.width !== resource.geometry?.width || frame.height !== resource.geometry.height)) {
            throw new Error('Projection geometry changed');
          }
          if (resource.driver !== driver) {
            // Composed text goes where its composition began. Another viewer has acted since: it must not land there.
            if (packet.input.kind === 'text' && packet.input.source === 'ime') {
              throw new ProjectionInputFailure(PROJECTION_NOT_SENT, false, { status: 'rejected', reason: PROJECTION_NOT_SENT });
            }
            // Passing over, or letting go of what this viewer does not hold, takes nothing from another.
            if (resource.driver && !acts(packet.input)) return { outcome: undefined };
          }
          await take(driver);
          signal.throwIfAborted();
          started = true;
          return { outcome: resource.source.input(packet.input, { frame, signal, viewer: driver, tell: value => viewer.ask(projectionAsk(value)) }) };
        });
        const session = dispatched.then(async ({ outcome }) => {
          const result = await outcome;
          if (result && result.status !== 'applied') throw new ProjectionInputFailure(result.reason, result.status === 'unknown', result);
          signal.throwIfAborted();
        });
        const next = resource.source.ordered ? dispatched : session;
        void next.finally(() => { resource.queued -= 1; }).catch(() => undefined);
        // One source's native input is ordered; a different source is never held behind it.
        resource.queue = next.then(() => undefined, () => undefined);
        let abort!: () => void;
        try {
          return await Promise.race([session, new Promise<never>((_resolve, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort();
          })]);
        } catch (error) {
          // A rejected release must still end this viewer's held controls, even
          // when the frame changed or its native driver refused the operation.
          if (releasesThisViewer()) return releaseBarrier();
          if (error instanceof ProjectionInputFailure) throw error;
          throw new ProjectionInputFailure(error instanceof Error ? error.message : String(error), started);
        } finally { signal.removeEventListener('abort', abort); }
      },
      close: (reason = 'Viewer closed') => viewer.close(reason),
    };
  }

  closeScope(scope: { sessionId: string } | { projectId: string }): void {
    for (const [id, resource] of this.resources) {
      if ('sessionId' in scope ? resource.principal.sessionId === scope.sessionId : resource.principal.projectId === scope.projectId) {
        void this.close(id, resource).catch(() => undefined);
      }
    }
  }

  private close(id: string, resource: Resource | undefined = this.resources.get(id)): Promise<void> {
    if (!resource) return Promise.resolve();
    if (resource.closing) return resource.closing;
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    resource.closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    this.resources.delete(id);
    liveWindowSourcesChanged(resource.principal.sessionId);
    resource.off();
    resource.controller.abort(new Error('Projection closed'));
    for (const viewer of resource.viewers) viewer.close('Projection closed');
    // Cancellation is immediate. Cleanup is ordered behind the in-flight callback, before the producer can exit.
    void resource.queue.then(async () => {
      for (const generation of resource.disconnected) {
        await resource.source.disconnect(generation);
        resource.disconnected.delete(generation);
      }
    }).finally(() => resource.source.close()).finally(resource.release).then(resolve, reject);
    return resource.closing;
  }
}
