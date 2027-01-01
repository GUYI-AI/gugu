import { projectionInput, PROJECTION_UNCONFIRMED, type ProjectionFrame, type ProjectionHostPacket, type ProjectionVideoFrame, type ProjectionInput, type ProjectionInputOutcome, type ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import type { ProjectionHost } from './projection-source';
import { projectionAsk, type ProjectionAsk } from '@shared/extensions/projection-ask';
import { ProjectionPresentationState, type ProjectionPresentation, type ProjectionPicture } from '@shared/extensions/projection-presentation';

export class ProjectionInputNotSent extends Error {}

/** Renderers ACK once a picture is decoded and in place, not after receiving bytes. Input goes out at once, in order. */
export async function projectionClient(host: ProjectionHost, id: string, options: {
  paint(frame: ProjectionFrame | ProjectionVideoFrame, current: () => boolean): Promise<void>;
  state?(state: 'connecting' | 'live' | 'closed', reason?: string): void;
  error?(error: unknown): void;
  painted?(frame: Pick<ProjectionFrame, 'sequence' | 'width' | 'height'> | null): void;
  presentation?(value: ProjectionPresentation | null): void;
  /** What the page asks of this viewer; `null` once it asks nothing. */
  ask?(value: ProjectionAsk | null): void;
}) {
  const watchId = crypto.randomUUID();
  const bridge = host.projection!;
  let generation = '';
  let painted = 0;
  let sequence = 0;
  let closed = false;
  let ready = false;
  /** Input was sent since the connection or the last release: the source may count this viewer as its driver. */
  let driving = false;
  let painting = Promise.resolve();
  let paintEpoch = 0;
  let resetting: Promise<void> | null = null;
  let presentation = new ProjectionPresentationState(id, value => options.presentation?.(value));
  const shown = (frame: ProjectionPicture | null) => { presentation.painted(frame); options.painted?.(frame); };
  /**
   * Input is sent the moment it happens, each after the one before, and never waits for a picture or for an earlier
   * input's answer, as screencast viewers (DevTools, steel-browser, neko) send it. Holding it until the picture it was on
   * was acknowledged made a slow page fill a 64-input queue in seconds, and the rest was thrown away.
   */
  const send = async (packet: Extract<ProjectionViewerPacket, { type: 'input' }>): Promise<ProjectionInputOutcome> => {
    try { return await bridge.send({ watchId, packet }) ?? { status: 'applied' }; }
    catch { return { status: 'unknown', reason: PROJECTION_UNCONFIRMED }; }
  };
  /** A packet that carries no input. The phone and remote live-picture transports answer a refusal instead of throwing it. */
  const deliver = async (packet: Extract<ProjectionViewerPacket, { type: 'ack' | 'answer' | 'compose' | 'release' }>) => {
    const outcome = await bridge.send({ watchId, packet });
    if (outcome && outcome.status !== 'applied') throw new Error(outcome.reason);
  };
  const state = (value: 'connecting' | 'live' | 'closed', reason?: string) => {
    ready = value === 'live';
    if (!ready) { paintEpoch++; shown(null); driving = false; }
    // A connection that was replaced takes its question with it.
    if (value !== 'live') options.ask?.(null);
    options.state?.(value, reason);
  };
  const receive = async (packet: ProjectionHostPacket) => {
    if (closed) return;
    if (packet.type === 'presentation') {
      try { presentation.receive(packet); } catch { presentation.close(); }
      return;
    }
    if (packet.type === 'state') {
      if (packet.state === 'connecting') {
        generation = packet.generation;
        presentation.close();
        presentation = new ProjectionPresentationState(packet.sourceId ?? id, value => options.presentation?.(value));
        presentation.connect(generation);
        painted = sequence = 0;
        state('connecting');
      } else if (packet.generation === generation && packet.state === 'closed') {
        generation = '';
        presentation.close();
        painted = 0;
        state('closed', packet.reason);
      }
      return;
    }
    if (packet.type === 'ask') {
      if (packet.generation === generation) options.ask?.(packet.ask && projectionAsk(packet.ask));
      return;
    }
    // The picture shown can come again, sharper (video from another computer); an older one never does.
    if (packet.generation !== generation || packet.frame.sequence < painted) return;
    const current = () => !closed && packet.generation === generation && packet.frame.sequence >= painted;
    let epoch = 0;
    const work = painting.then(async () => {
      if (!current()) return false;
      epoch = ++paintEpoch;
      ready = false;
      // Serial painting prevents an older decode from replacing a newer picture. The picture on screen stays the shown
      // one until this one replaces it: a watched source sends the next picture as soon as one is shown.
      await options.paint(packet.frame, current);
      if (!current()) return false;
      painted = packet.frame.sequence;
      shown({ sequence: painted, width: packet.frame.width, height: packet.frame.height,
        ...(packet.frame.target ? { target: packet.frame.target } : {}) });
      return true;
    });
    // An ACK may stall independently of decoding the next generation's picture.
    painting = work.then(() => {}, () => {});
    try {
      if (!await work) return;
      // @@@live-on-ack-sent - The view is live once this picture is shown and its ACK is on its way: input sent from now
      // follows it. Not on the ACK's answer: the next picture, sent because of this ACK, often arrives first, and over a
      // slow link that happens every time, leaving the view "connecting" with input disabled.
      const answered = deliver({ type: 'ack', generation: packet.generation, frame: packet.frame.sequence });
      if (!closed && packet.generation === generation) state('live');
      await answered;
    } catch (error) {
      if (closed || packet.generation !== generation || paintEpoch !== epoch) return;
      ready = false;
      shown(null);
      options.error?.(error);
    }
  };
  const off = host.onProjection!((watch, packet) => {
    if (watch === watchId) void receive(packet);
  });
  state('connecting');
  try { await bridge.watch({ id, watchId, presentation: 1 }); }
  catch (error) { closed = true; off(); state('closed'); throw error; }
  function reset() {
      if (closed) return Promise.reject(new Error('Projection is closed'));
      if (resetting) return resetting;
      generation = '';
      presentation.close();
      painted = sequence = 0;
      state('connecting');
      resetting = bridge.watch({ id, watchId, presentation: 1 }).catch((error: unknown) => {
        state('closed', error instanceof Error ? error.message : String(error));
        throw error;
      }).finally(() => { resetting = null; });
      return resetting;
  }
  return Object.freeze({
    reset,
    input(raw: ProjectionInput, sent?: () => void) {
      // The painted picture is what the person acts on; its ACK went out before this input.
      if (closed || !generation || !painted) return Promise.reject(new ProjectionInputNotSent('Projection is not ready for input'));
      let input: ProjectionInput;
      try { input = projectionInput(raw); }
      catch (error) { return Promise.reject(new ProjectionInputNotSent(error instanceof Error ? error.message : String(error))); }
      driving = true;
      const sending = send({ type: 'input', generation, frame: painted, sequence: ++sequence, input });
      sent?.();
      return sending;
    },
    async answer(id: string, choice: string) {
      if (closed || !generation) return;
      await deliver({ type: 'answer', generation, id, choice });
    },
    async compose() {
      if (closed || !generation || !painted) return;
      driving = true;
      await deliver({ type: 'compose', generation });
    },
    async release() {
      if (closed || !driving) return;
      driving = false;
      const current = generation;
      try { await deliver({ type: 'release', generation: current }); }
      catch (error) { if (!closed && current === generation) throw error; }
    },
    async close() {
      if (closed) return;
      closed = true;
      presentation.close();
      ready = false;
      off();
      try { await bridge.unwatch({ watchId }); }
      finally { state('closed'); }
    },
  });
}
