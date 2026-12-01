import { openProjectionVideo, type DecodedProjectionFrame } from '../../../native/projection-media/web/viewer.mjs';
import { projectionInput, projectionInputOutcome, PROJECTION_UNCONFIRMED, type ProjectionInput, type ProjectionInputOutcome, type ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import { ProjectionInputNotSent, ProjectionInputQueue } from './projection-input-queue';
import type { ProjectionHost } from './projection-source';
import { ProjectionPresentationState, projectionPresentationPacket, projectionTarget, type ProjectionPicture, type ProjectionPresentation } from '@shared/extensions/projection-presentation';

type ProjectionVideoOptions = {
  frame(frame: DecodedProjectionFrame | null): void;
  state?(state: 'connecting' | 'live' | 'closed', reason?: string): void;
  error?(error: unknown): void;
  presentation?(value: ProjectionPresentation | null): void;
};
type ReportState = NonNullable<ProjectionVideoOptions['state']>;
type SendControl = (data: string) => void | Promise<void>;
type Media = Awaited<ReturnType<typeof openProjectionVideo>>;
type ControlMessage = { type?: unknown; generation?: unknown; sequence?: unknown };
type InputPacket = Extract<ProjectionViewerPacket, { type: 'input' }>;
type SettleInput = (sequence: number, outcome: ProjectionInputOutcome) => void;
type Pending = { resolve(outcome: ProjectionInputOutcome): void; timer: ReturnType<typeof setTimeout> };
function paintProjectionTarget(
  presentation: ProjectionPresentationState,
  decoded: DecodedProjectionFrame | null,
  targets: ReadonlyMap<number, ProjectionPicture>,
): void {
  const target = decoded && targets.get(decoded.sequence);
  presentation.painted(decoded && target && target.width === decoded.width && target.height === decoded.height ? target : null);
}

function settleProjectionInput(pending: Map<number, Pending>, sequence: number, outcome: ProjectionInputOutcome): void {
  const entry = pending.get(sequence); if (!entry) return;
  pending.delete(sequence); clearTimeout(entry.timer); entry.resolve(outcome);
}

async function sendProjectionInput(
  packet: InputPacket,
  ready: boolean,
  generation: string,
  media: Media | undefined,
  pending: Map<number, Pending>,
  settle: SettleInput,
  invalidate: () => void,
): Promise<ProjectionInputOutcome> {
  if (!ready || packet.generation !== generation || !media) throw new ProjectionInputNotSent('Projection video changed');
  const outcome = Promise.withResolvers<ProjectionInputOutcome>();
  // Only a missing execution receipt is uncertain; the intent is never retried.
  const timer = setTimeout(() => {
    settle(packet.sequence, { status: 'unknown', reason: PROJECTION_UNCONFIRMED });
    invalidate();
  }, 30_000);
  pending.set(packet.sequence, { resolve: outcome.resolve, timer });
  try { await media.sendControl(JSON.stringify(packet)); }
  catch { settle(packet.sequence, { status: 'unknown', reason: PROJECTION_UNCONFIRMED }); }
  return outcome.promise;
}

function readProjectionGeneration(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 128) throw new Error('Invalid projection generation');
  return value;
}

function handleProjectionControl(
  value: ControlMessage,
  generation: string,
  presentation: ProjectionPresentationState,
  targets: Map<number, ProjectionPicture>,
  decorate: () => void,
  settle: SettleInput,
): void {
  if (value.type === 'presentation') {
    try { presentation.receive(projectionPresentationPacket(value)); } catch { presentation.close(); }
  } else if (value.type === 'projection-target' && value.generation === generation) {
    const target = value as unknown as { sequence: number; width: number; height: number; target: unknown };
    try {
      if (![target.sequence, target.width, target.height].every(n => Number.isSafeInteger(n) && n > 0)
        || target.width > 8192 || target.height > 8192) throw new Error('Invalid projection target frame');
      targets.set(target.sequence, { sequence: target.sequence, width: target.width, height: target.height,
        ...(target.target === null ? {} : { target: projectionTarget(target.target) }) });
    } catch { presentation.close(); return; }
    if (targets.size > 64) targets.delete(targets.keys().next().value!);
    decorate();
  } else if (value.type === 'input-result' && value.generation === generation && Number.isSafeInteger(value.sequence)) {
    settle(value.sequence as number, projectionInputOutcome(value));
  }
}

function isCurrentViewer(current: number, epoch: number, closed: boolean): boolean {
  return current === epoch && !closed;
}

function disconnectProjection(
  current: number,
  epoch: number,
  closed: boolean,
  error: unknown,
  invalidate: () => void,
  state: ReportState,
  options: ProjectionVideoOptions,
): void {
  if (!isCurrentViewer(current, epoch, closed)) return;
  invalidate(); state('closed', 'media-unavailable'); options.error?.(error);
}

function publishProjectionFrame(
  frame: DecodedProjectionFrame | null,
  send: SendControl,
  options: ProjectionVideoOptions,
  state: ReportState,
  recordPainted: (sequence: number) => void,
  currentGeneration: () => string,
  acknowledged: () => void,
  failed: (error: unknown) => void,
): void {
  recordPainted(frame?.sequence ?? 0); options.frame(frame);
  if (!frame || !currentGeneration()) { state('connecting'); return; }
  recordPainted(frame.sequence);
  void Promise.resolve(send(JSON.stringify({ type: 'ack', generation: currentGeneration(), frame: frame.sequence })))
    .then(acknowledged, failed);
}

function projectionFrameAcknowledged(
  current: number, epoch: number, painting: number, paintEpoch: number, closed: boolean, state: ReportState,
): void {
  if (current === epoch && painting === paintEpoch && !closed) state('live');
}

function queueProjectionInput(
  raw: ProjectionInput,
  closed: boolean,
  ready: boolean,
  painted: number,
  generation: string,
  enqueue: (input: ProjectionInput) => Promise<ProjectionInputOutcome>,
): Promise<ProjectionInputOutcome> {
  if (closed || !ready || !painted || !generation) return Promise.reject(new ProjectionInputNotSent('Projection video is not ready for input'));
  let input: ProjectionInput;
  try { input = projectionInput(raw); } catch (error) { return Promise.reject(new ProjectionInputNotSent(String(error))); }
  return enqueue(input);
}

/** Existing media transport plus execution receipts; SCTP admission is never reported as applied input. */
export async function projectionVideoClient(host: ProjectionHost, video: HTMLVideoElement, sourceId: string, options: ProjectionVideoOptions) {
  const bridge = host.projectionMedia;
  if (!bridge) throw new Error('This host has no direct projection media viewer');
  let epoch = 0, paintEpoch = 0, sequence = 0, painted = 0, generation = '', ready = false, closed = false;
  let media: Media | undefined, viewerId: string | undefined;
  let resetting: Promise<void> | undefined;
  const pending = new Map<number, Pending>();
  const presentation = new ProjectionPresentationState(sourceId, value => options.presentation?.(value));
  const targets = new Map<number, ProjectionPicture>();
  let decoded: DecodedProjectionFrame | null = null;
  const decorate = () => paintProjectionTarget(presentation, decoded, targets);
  const settle: SettleInput = (sequence, outcome) => settleProjectionInput(pending, sequence, outcome);
  const invalidate = () => {
    decoded = null; targets.clear(); presentation.close();
    ready = false; painted = 0; paintEpoch++; options.frame(null); inputs.clear();
    for (const sequence of pending.keys()) settle(sequence, { status: 'unknown', reason: PROJECTION_UNCONFIRMED });
  };
  const inputs = new ProjectionInputQueue(
    packet => sendProjectionInput(packet, ready, generation, media, pending, settle, invalidate),
    () => reset(),
  );
  const state = (value: 'connecting' | 'live' | 'closed', reason?: string) => { ready = value === 'live'; options.state?.(value, reason); };
  const disconnect = (current: number, error: unknown) =>
    disconnectProjection(current, epoch, closed, error, invalidate, state, options);
  const recordPainted = (paintedSequence: number) => { painted = paintedSequence; };
  async function open(): Promise<void> {
    const current = ++epoch;
    invalidate(); generation = ''; sequence = 0; state('connecting');
    const previous = viewerId; viewerId = undefined;
    media?.close(); media = undefined;
    if (previous) await bridge!.close({ id: previous });
    const lease = await bridge!.open({ sourceId });
    if (!isCurrentViewer(current, epoch, closed)) { await bridge!.close({ id: lease.id }); throw new Error('Projection viewer closed during startup'); }
    viewerId = lease.id;
    try {
      const stream = await openProjectionVideo({ video, offer: lease.offer,
        answer: answer => bridge!.answer({ id: lease.id, answer }),
        prepareControl: data => bridge!.sign({ id: lease.id, data }),
        onControl: data => {
          if (!isCurrentViewer(current, epoch, closed)) return;
          const value = JSON.parse(data) as ControlMessage;
          if (value.type === 'projection-generation') {
            const nextGeneration = readProjectionGeneration(value.generation);
            invalidate(); generation = nextGeneration; presentation.connect(generation); sequence = 0; state('connecting');
          } else {
            handleProjectionControl(value, generation, presentation, targets, decorate, settle);
          }
        },
        onFrame: (frame, send) => {
          if (!isCurrentViewer(current, epoch, closed)) return;
          decoded = frame; decorate();
          const painting = ++paintEpoch;
          ready = false;
          publishProjectionFrame(frame, send, options, state, recordPainted, () => generation,
            () => projectionFrameAcknowledged(current, epoch, painting, paintEpoch, closed, state),
            (error: unknown) => disconnect(current, error));
        },
      });
      if (!isCurrentViewer(current, epoch, closed)) { stream.close(); return; }
      media = stream;
      void stream.closed.catch((error: unknown) => disconnect(current, error));
    } catch (error) {
      if (viewerId === lease.id) viewerId = undefined;
      await bridge!.close({ id: lease.id }); throw error;
    }
  }
  function reset(): Promise<void> {
    if (closed) return Promise.reject(new Error('Projection is closed'));
    resetting ??= open().catch((error: unknown) => { state('closed', 'media-unavailable'); throw error; }).finally(() => { resetting = undefined; });
    return resetting;
  }
  try { await reset(); } catch (error) { closed = true; invalidate(); throw error; }
  return Object.freeze({ reset,
    input(raw: ProjectionInput, sent?: () => void) {
      return queueProjectionInput(raw, closed, ready, painted, generation,
        input => inputs.push({ type: 'input', generation, frame: painted, sequence: ++sequence, input }, sent));
    },
    async close() {
      if (closed) return; closed = true; epoch++; invalidate();
      media?.close(); media = undefined;
      const id = viewerId; viewerId = undefined;
      try { if (id) await bridge!.close({ id }); } finally { state('closed'); }
    },
  });
}
