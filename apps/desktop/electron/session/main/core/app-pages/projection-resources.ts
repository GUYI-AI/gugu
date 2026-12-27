import { randomUUID } from 'node:crypto';
import { ProjectionInputFailure } from './projection-input';
import { liveWindowSourcesChanged } from './live-window-source-changes';
import {
  projectionFrame, projectionViewerPacket, isProjectionRelease,
  type ProjectionFrame, type ProjectionInput, type ProjectionInputOutcome,
} from '@shared/extensions/projection-protocol';
import { openAppProgramAccess } from '../sessions/app-session-calls';
import { ProjectionViewer, type ProjectionConnection } from './projection-viewer';
import { anySignal } from '@gugu/core/shared/anySignal';
import { projectionPresentation, sameProjectionPicture, type ProjectionPresentation } from '@shared/extensions/projection-presentation';

/** Supplied by the invoking tool/page's host binding, never by an App's parameters. */
interface ProjectionPrincipal { extensionId: string; sessionId: string; projectId?: string }
export interface ProjectionSource {
  input(input: ProjectionInput, context: { frame: ProjectionFrame; signal: AbortSignal; viewer: string }): Promise<ProjectionInputOutcome | void>;
  /** Release this viewer's held keys/buttons before another viewer's next input. */
  disconnect(viewer: string): Promise<void>;
  /**
   * Capture again: a viewer has just connected, or has shown its last picture and is waiting for the next. Never resend a
   * retained old picture. Viewers acknowledge one picture at a time, so this pace is theirs; the source may defer, not drop.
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
  queue: Promise<void>;
  queued: number;
  disconnected: Set<string>;
  driver: string | null;
  closing?: Promise<void>;
};
const same = (a: ProjectionPrincipal, b: ProjectionPrincipal) => a.extensionId === b.extensionId && a.sessionId === b.sessionId;

/** Generic picture/input resources. This registry neither finds native windows nor implements a driver. */
export class AppProjections {
  private readonly resources = new Map<string, Resource>();

  constructor(private readonly authorize: (principal: ProjectionPrincipal) => void) {}

  open(principal: ProjectionPrincipal, source: ProjectionSource, parent?: AbortSignal): {
    id: string; publish(frame: unknown): void; present(value: unknown): void; close(): Promise<void>; isClosing(): boolean;
  } {
    if (!principal.extensionId || !principal.sessionId) throw new Error('Projection needs an App and a session');
    this.authorize(principal);
    // Register before capture starts: revoking while startup is pending cannot leave an unowned resource.
    const access = openAppProgramAccess(principal.extensionId, parent);
    const controller = new AbortController();
    const id = randomUUID();
    const resource: Resource = {
      principal: { ...principal }, source, controller, release: access.release, off: () => {},
      driver: null, sequence: 0, picture: null, presentationRevision: 0,
      geometry: null, viewers: new Set(), queue: Promise.resolve(), queued: 0, disconnected: new Set(),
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
        for (const viewer of resource.viewers) viewer.publish(frame);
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

  /** Internal host authority: resolve the real resource, never treat signaling payloads as a grant. */
  sourceAccess(principal: ProjectionPrincipal, id: string): { signal: AbortSignal; assertCurrent(): void } {
    const resource = this.resources.get(id);
    if (!resource || !same(principal, resource.principal)) throw new Error('Projection is not in this App session');
    const bound = { ...resource.principal };
    const assertCurrent = () => {
      this.authorize(bound);
      resource.controller.signal.throwIfAborted();
      if (this.resources.get(id) !== resource) throw new Error('Projection resource was replaced');
    };
    assertCurrent();
    return Object.freeze({ signal: resource.controller.signal, assertCurrent });
  }

  connect(principal: ProjectionPrincipal, id: string, connection: ProjectionConnection): {
    receive(packet: unknown): Promise<void>; close(reason?: string): void; disconnect(): Promise<void>;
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
    let disconnected: Promise<void> = Promise.resolve();
    // Behind the inputs already admitted: what a viewer sent before letting go is still sent under that name.
    const release = (driver: string) => {
      resource.disconnected.add(driver);
      const released = resource.queue.then(drain);
      resource.queue = released.catch(() => { void this.close(id, resource).catch(() => undefined); });
      return released;
    };
    const viewer = new ProjectionViewer(randomUUID(), resource.sequence, { ...connection, sourceId: id }, (gone) => {
      resource.viewers.delete(gone);
      disconnected = release(gone.driver);
    });
    if (!viewer.abort.signal.aborted) {
      resource.viewers.add(viewer);
    }
    try { resource.source.refresh(); }
    catch { viewer.close('Capture failed'); throw new Error('Projection capture failed'); }
    return {
      receive: async (raw) => {
        this.authorize(principal);
        resource.controller.signal.throwIfAborted();
        const packet = projectionViewerPacket(raw);
        if (packet.type === 'ack') {
          viewer.ack(packet);
          // Someone is still looking: a picture that stops changing goes stale, and its source refuses input on it.
          resource.source.refresh();
          return;
        }
        if (packet.type === 'release') return release(viewer.letGo(packet.generation));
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
          if (resource.driver && resource.driver !== driver) throw new Error('Projection is controlled by another viewer');
          resource.driver = driver;
          started = true;
          return { outcome: resource.source.input(packet.input, { frame, signal, viewer: driver }) };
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
      // The direct-media authority must release held native input before its lease.
      // Keep the uncaught cleanup result even though the resource queue handles failure.
      disconnect: async () => { viewer.close('Viewer closed'); await disconnected; },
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
