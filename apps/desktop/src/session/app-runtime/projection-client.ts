import { projectionInput, PROJECTION_UNCONFIRMED, type ProjectionPictureName, type ProjectionFrame, type ProjectionHostPacket, type ProjectionInput, type ProjectionInputOutcome, type ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import type { ProjectionHost } from './projection-source';
import { projectionAsk, type ProjectionAsk } from '@shared/extensions/projection-ask';
import { ProjectionPresentationState, type ProjectionPresentation, type ProjectionPicture } from '@shared/extensions/projection-presentation';

export class ProjectionInputNotSent extends Error {}
/** Fired on the watched video as its connection is about to end, with the last picture still on it. */
export const PROJECTION_HOLD = 'projectionhold';

/** A picture is the one shown once the video shows it and the source has said which frame it is. Input goes out at once, in order. */
export async function projectionClient(host: ProjectionHost, id: string, options: {
  /** Where the watched picture plays. */
  video: HTMLVideoElement;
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
  const video = options.video;
  let peer: RTCPeerConnection | null = null;
  /** The source's signalling, applied in the order it came. */
  let signalling: Promise<unknown> = Promise.resolve();
  /** Which source frame each picture of the video is, and the picture on screen. */
  const names = new Map<number, ProjectionPictureName>();
  let onScreen: number | null = null;
  let channel: RTCDataChannel | null = null;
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
  const deliver = async (packet: Extract<ProjectionViewerPacket, { type: 'peer' | 'answer' | 'compose' | 'release' }>) => {
    const outcome = await bridge.send({ watchId, packet });
    if (outcome && outcome.status !== 'applied') throw new Error(outcome.reason);
  };
  const state = (value: 'connecting' | 'live' | 'closed', reason?: string) => {
    ready = value === 'live';
    if (!ready) { shown(null); driving = false; }
    // A connection that was replaced takes its question with it.
    if (value !== 'live') options.ask?.(null);
    options.state?.(value, reason);
  };
  /** The picture on screen has a name: it is the one the person sees and acts on. */
  const show = () => {
    const name = onScreen === null ? undefined : names.get(onScreen);
    // Nothing on screen is live while the connection is broken, whatever was still buffered.
    if (closed || peer?.connectionState === 'disconnected' || !generation || !name || name.sequence === painted) return;
    painted = name.sequence;
    shown({ sequence: painted, width: name.width, height: name.height, ...(name.target ? { target: name.target } : {}) });
    if (!ready) state('live');
    // The source captures its next picture at this viewer's pace.
    if (channel?.readyState === 'open') channel.send(String(painted));
  };
  let watching = video.requestVideoFrameCallback(function next(_now, metadata) {
    onScreen = metadata.rtpTimestamp === undefined ? null : metadata.rtpTimestamp >>> 0;
    show();
    watching = video.requestVideoFrameCallback(next);
  });
  /**
   * The last picture stays on the video; nothing more arrives. Paused first: closing the connection ends the track, which
   * blanks a video still playing it. Whoever plays the same stream elsewhere is told to pause at the same moment.
   */
  const hangUp = () => {
    if (peer) { video.pause(); video.dispatchEvent(new Event(PROJECTION_HOLD)); }
    peer?.close(); peer = null; channel = null; names.clear(); onScreen = null;
  };
  const connect = async (of: string, offer: string, iceServers: RTCIceServer[]) => {
    hangUp();
    const connection = peer = new RTCPeerConnection({ iceServers });
    const current = () => !closed && peer === connection && generation === of;
    /**
     * The connection broke: the last picture stays, what this viewer holds down at the source is let go, and nothing is
     * sent until a picture is live again. Input is never kept to be sent later.
     */
    const hold = () => {
      if (driving) void deliver({ type: 'release', generation: of }).catch(() => {});
      painted = 0;
      state('connecting');
    };
    const failed = (error: unknown) => { if (current()) { hold(); options.error?.(error); } };
    connection.ontrack = event => {
      if (!current()) return;
      video.srcObject = new MediaStream([event.track]);
      void video.play().catch(failed);
    };
    connection.ondatachannel = event => {
      channel = event.channel;
      event.channel.onmessage = message => {
        if (!current()) return;
        const name = JSON.parse(message.data as string) as ProjectionPictureName;
        names.set(name.rtp, name);
        if (names.size > 256) names.delete(names.keys().next().value!);
        show();
      };
    };
    connection.onicecandidate = event => {
      if (event.candidate && current()) void deliver({ type: 'peer', generation: of, candidate: event.candidate.toJSON() as { candidate: string } }).catch(failed);
    };
    connection.onconnectionstatechange = () => {
      if (!current()) return;
      if (connection.connectionState === 'failed') failed(new Error('The picture connection failed'));
      else if (connection.connectionState === 'disconnected') hold();
      else if (connection.connectionState === 'connected') show();
    };
    await connection.setRemoteDescription({ type: 'offer', sdp: offer });
    await connection.setLocalDescription(await connection.createAnswer());
    if (current()) await deliver({ type: 'peer', generation: of, answer: connection.localDescription!.sdp });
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
        hangUp();
        state('connecting');
      } else if (packet.generation === generation && packet.state === 'closed') {
        generation = '';
        presentation.close();
        painted = 0;
        hangUp();
        state('closed', packet.reason);
      }
      return;
    }
    if (packet.type === 'ask') {
      if (packet.generation === generation) options.ask?.(packet.ask && projectionAsk(packet.ask));
      return;
    }
    if (packet.generation !== generation) return;
    const of = packet.generation;
    signalling = signalling.then(async () => {
      if (closed || generation !== of) return;
      if ('offer' in packet) await connect(of, packet.offer, packet.iceServers);
      else await peer?.addIceCandidate(packet.candidate);
    }).catch((error: unknown) => {
      if (closed || generation !== of) return;
      ready = false;
      shown(null);
      options.error?.(error);
    });
  };
  const off = host.onProjection!((watch, packet) => {
    if (watch === watchId) void receive(packet);
  });
  state('connecting');
  try { await bridge.watch({ id, watchId, presentation: 1 }); }
  catch (error) { closed = true; off(); video.cancelVideoFrameCallback(watching); state('closed'); throw error; }
  function reset() {
      if (closed) return Promise.reject(new Error('Projection is closed'));
      if (resetting) return resetting;
      generation = '';
      presentation.close();
      painted = sequence = 0;
      hangUp();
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
      // The picture on screen is what the person acts on.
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
      video.cancelVideoFrameCallback(watching);
      hangUp();
      try { await bridge.unwatch({ watchId }); }
      finally { state('closed'); }
    },
  });
}
