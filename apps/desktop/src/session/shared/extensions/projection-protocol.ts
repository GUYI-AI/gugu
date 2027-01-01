import { projectionTarget, type ProjectionTarget, type ProjectionPresentationPacket } from './projection-presentation';
import type { ProjectionAsk } from './projection-ask';

/**
 * The preview feed of a page's picture, and shared input semantics. A source publishes still pictures. A viewer on this
 * computer is sent those; a viewer on another computer is sent them as one video stream (picture-encoder.ts).
 */
const PROJECTION_TEXT_LENGTH = 64 * 1024;
export const PROJECTION_NOT_SENT = 'Input was not sent. Refresh the view and try again.';
export const PROJECTION_UNCONFIRMED = 'Input may have been applied. Check the target before trying again.';

export type ProjectionFrame = {
  /** Increasing within this source. A reconnect requires a newly published frame. */
  sequence: number;
  /** The source's input coordinate space; the encoded image may have a different pixel density. */
  width: number;
  height: number;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string;
  /** App-owned identity of the actual captured target. Absent on legacy producers. */
  target?: ProjectionTarget;
};

/** Constrained Baseline, level 5.2: every Chrome encodes it, and it decodes picture for picture, on iOS 16.4 up. */
export const PROJECTION_VIDEO_CODEC = 'avc1.42E034';

/**
 * One picture of the stream another computer is sent: an Annex B H.264 access unit, which the one before it leads to.
 * `follows` is that one's `sequence`: several are on their way at once, and one that does not follow the last decoded
 * (a push was lost) cannot be decoded.
 */
export type ProjectionVideoFrame = Omit<ProjectionFrame, 'mime' | 'data'> & { mime: 'video/h264'; key: boolean; data: string; follows: number };

/** Rejected means the driver did not apply it; unknown must never be automatically replayed. */
export type ProjectionInputOutcome = { status: 'applied' } | { status: 'rejected' | 'unknown'; reason: string };

type Modifiers = Array<'alt' | 'control' | 'meta' | 'shift'>;
export type ProjectionInput =
  /** `clicks`: this press is the second or third of a double or triple click. */
  | { kind: 'pointer'; action: 'move' | 'down' | 'up'; x: number; y: number; button: 'left' | 'middle' | 'right'; modifiers?: Modifiers; clicks?: 2 | 3 }
  /** A web page's deltas are in its own CSS pixels, as the frame is. */
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers?: Modifiers }
  | { kind: 'key'; action: 'down' | 'up'; key: string; modifiers?: Modifiers }
  | { kind: 'text'; text: string; source?: 'typing' | 'ime' | 'paste' };

export const isProjectionRelease = (input: ProjectionInput): boolean =>
  (input.kind === 'key' || input.kind === 'pointer') && input.action === 'up';

/** Pointer coordinates are normalized in the frame's input space, independent of view size and pixel density. */
export type ProjectionViewerPacket =
  | { type: 'ack'; generation: string; frame: number }
  | { type: 'input'; generation: string; frame: number; sequence: number; input: ProjectionInput }
  /** The viewer's person started composing text: it takes the source now, and the composed text goes in only while it still has it. */
  | { type: 'compose'; generation: string }
  /** The viewer's person looked away: release what it held. The pictures go on. */
  | { type: 'release'; generation: string }
  /** What the person chose to what the page asked: `ok`, `cancel`, or a menu row. */
  | { type: 'answer'; generation: string; id: string; choice: string };

export type ProjectionHostPacket =
  | { type: 'state'; generation: string; state: 'connecting' | 'live' | 'closed'; reason?: string; sourceId?: string }
  | { type: 'frame'; generation: string; frame: ProjectionFrame | ProjectionVideoFrame }
  | ProjectionPresentationPacket
  /** What the page asks of this viewer now; `null` once it asks nothing. */
  | { type: 'ask'; generation: string; ask: ProjectionAsk | null };

export type ProjectionSourceEvent =
  | { type: 'refresh'; id: string }
  | { type: 'close'; id: string }
  | { type: 'cancel'; id: string; requestId: string }
  | { type: 'disconnect'; id: string; requestId: string; viewer: string }
  | { type: 'input'; id: string; requestId: string; viewer: string; input: ProjectionInput; frame: Pick<ProjectionFrame, 'sequence' | 'width' | 'height'> };

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid projection packet');
  return value as Record<string, unknown>;
};

export function projectionInputOutcome(raw: unknown): ProjectionInputOutcome {
  if (raw === undefined) return { status: 'applied' };
  const value = record(raw);
  if (value.status === 'applied') return { status: 'applied' };
  if ((value.status === 'rejected' || value.status === 'unknown') && typeof value.reason === 'string') {
    return { status: value.status, reason: value.reason.slice(0, 1000) };
  }
  throw new Error('Invalid projection input outcome');
}

export function projectionFrame(raw: unknown): ProjectionFrame {
  const value = record(raw);
  const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
  if (typeof value.data !== 'string' || typeof value.mime !== 'string') throw new Error('Invalid projection frame');
  if (!positive(value.sequence) || !positive(value.width) || !positive(value.height)
    || value.width > 8192 || value.height > 8192 || value.width * value.height > 16_777_216
    || !['image/png', 'image/jpeg', 'image/webp'].includes(value.mime)
    || !value.data.length || value.data.length % 4 !== 0
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) throw new Error('Invalid projection frame');
  // Snapshot the scalar fields: a producer retaining its object cannot change an admitted frame.
  return { sequence: value.sequence, width: value.width, height: value.height, mime: value.mime as ProjectionFrame['mime'], data: value.data,
    ...(value.target === undefined ? {} : { target: projectionTarget(value.target) }) };
}

export function projectionInput(raw: unknown): ProjectionInput {
  const value = record(raw);
  const point = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  const modifiers = value.modifiers;
  if (modifiers !== undefined && (!Array.isArray(modifiers) || modifiers.length > 4
    || modifiers.some(v => !['alt', 'control', 'meta', 'shift'].includes(v)))) {
    throw new Error('Invalid projection modifiers');
  }
  const withModifiers = modifiers ? { modifiers: [...modifiers as Modifiers] } : {};
  switch (value.kind) {
    case 'pointer':
      if (point(value.x) && point(value.y) && typeof value.action === 'string' && ['move', 'down', 'up'].includes(value.action)
        && typeof value.button === 'string' && ['left', 'middle', 'right'].includes(value.button)
        && (value.clicks === undefined || value.clicks === 2 || value.clicks === 3)) return {
        kind: value.kind, action: value.action as 'move' | 'down' | 'up', x: value.x, y: value.y,
        button: value.button as 'left' | 'middle' | 'right', ...withModifiers,
        ...(value.clicks === undefined ? {} : { clicks: value.clicks }),
      };
      break;
    case 'wheel':
      if (point(value.x) && point(value.y) && typeof value.deltaX === 'number' && typeof value.deltaY === 'number'
        && Number.isFinite(value.deltaX) && Number.isFinite(value.deltaY)
        && Math.abs(value.deltaX) <= 10_000 && Math.abs(value.deltaY) <= 10_000) return {
        kind: value.kind, x: value.x, y: value.y, deltaX: value.deltaX, deltaY: value.deltaY, ...withModifiers,
      };
      break;
    case 'key':
      if (typeof value.action === 'string' && ['down', 'up'].includes(value.action)
        && typeof value.key === 'string' && value.key.length > 0 && value.key.length <= 128) return {
        kind: value.kind, action: value.action as 'down' | 'up', key: value.key, ...withModifiers,
      };
      break;
    case 'text':
      if (typeof value.text === 'string' && value.text.length <= PROJECTION_TEXT_LENGTH
        && (value.source === undefined || value.source === 'typing' || value.source === 'ime' || value.source === 'paste')) {
        return { kind: value.kind, text: value.text, ...(value.source === undefined ? {} : { source: value.source }) };
      }
      break;
  }
  throw new Error('Invalid projection input');
}

export function projectionViewerPacket(raw: unknown): ProjectionViewerPacket {
  const value = record(raw);
  if (typeof value.generation !== 'string' || !value.generation || value.generation.length > 128) {
    throw new Error('Invalid projection viewer packet');
  }
  if (value.type === 'release' || value.type === 'compose') return { type: value.type, generation: value.generation };
  if (value.type === 'answer') {
    const { id, choice } = value;
    if (typeof id !== 'string' || id.length > 64 || typeof choice !== 'string' || choice.length > 32) throw new Error('Invalid projection packet');
    return { type: 'answer', generation: value.generation, id, choice };
  }
  if (typeof value.frame !== 'number' || !Number.isSafeInteger(value.frame) || value.frame < 1) {
    throw new Error('Invalid projection viewer packet');
  }
  if (value.type === 'ack') return { type: value.type, generation: value.generation, frame: value.frame };
  if (value.type === 'input' && typeof value.sequence === 'number' && Number.isSafeInteger(value.sequence) && value.sequence > 0) {
    return { type: value.type, generation: value.generation, frame: value.frame, sequence: value.sequence, input: projectionInput(value.input) };
  }
  throw new Error('Invalid projection viewer packet');
}
