/** A watched source for the browser tests: the product's sender script, in this same page, over real WebRTC. */
import type { ProjectionFrame, ProjectionHostPacket, ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import { PICTURE_SENDER_SCRIPT } from '@shared/extensions/picture-sender-page';

type SenderEvent = { viewer: string; candidate?: { candidate: string }; shown?: number };
type Pictures = {
  draw(source: string, frame: Omit<ProjectionFrame, 'data'>, data: string): Promise<void>;
  offer(source: string, viewer: string, iceServers: RTCIceServer[]): Promise<string>;
  answer(viewer: string, sdp: string): Promise<void>;
  ice(viewer: string, candidate: RTCIceCandidateInit): Promise<void>;
  leave(viewer: string): void;
  close(source: string): void;
  next(): Promise<SenderEvent[]>;
};

const listeners = new Map<string, (event: SenderEvent) => void>();
let pictures: Pictures | undefined;
function sender(): Pictures {
  if (pictures) return pictures;
  (0, eval)(PICTURE_SENDER_SCRIPT);
  const opened = pictures = (window as unknown as { guguPictures: Pictures }).guguPictures;
  void (async () => { for (;;) for (const event of await opened.next()) listeners.get(event.viewer)?.(event); })();
  return opened;
}

export function videoSource(emit: (packet: ProjectionHostPacket) => void) {
  const source = crypto.randomUUID();
  let viewer = '';
  let generation = '';
  /** The frames the viewer said it has shown. */
  const shown: number[] = [];
  const leave = () => { if (viewer) { listeners.delete(viewer); sender().leave(viewer); viewer = ''; } };
  return {
    shown,
    /** A new connection of this generation, as a host opens one. */
    async connect(next: string, sourceId?: string): Promise<void> {
      leave();
      generation = next;
      const mine = viewer = crypto.randomUUID();
      emit({ type: 'state', generation: next, state: 'connecting', ...(sourceId ? { sourceId } : {}) });
      let offered = false;
      const early: Array<{ candidate: string }> = [];
      const found = (candidate: { candidate: string }) => emit({ type: 'peer', generation: next, candidate });
      listeners.set(mine, event => {
        if (event.shown !== undefined) shown.push(event.shown);
        else if (event.candidate) { if (offered) found(event.candidate); else early.push(event.candidate); }
      });
      const offer = await sender().offer(source, mine, []);
      if (viewer !== mine) return;
      offered = true;
      emit({ type: 'peer', generation: next, offer, iceServers: [] });
      for (const candidate of early) found(candidate);
    },
    draw({ data, ...frame }: ProjectionFrame): Promise<void> { return sender().draw(source, frame, data); },
    /** What the viewer sent: its side of the connection is handed to the sender. */
    heard(packet: ProjectionViewerPacket): void {
      if (packet.type !== 'peer' || packet.generation !== generation || !viewer) return;
      void ('answer' in packet ? sender().answer(viewer, packet.answer) : sender().ice(viewer, packet.candidate)).catch(() => {});
    },
    /** The connection breaks on the source's side, with nothing said to the viewer. */
    drop: leave,
    close(): void { leave(); sender().close(source); },
  };
}

/** A picture of one color, as a source's screencast hands it over. */
export function solid(color: string, width = 640, height = 480): string {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toDataURL().split(',')[1]!;
}

/** The color in the middle of the picture a video shows now: 'red', 'blue', or '' for none. */
export function colorOf(video: HTMLVideoElement): 'red' | 'blue' | 'black' | '' {
  if (!video.videoWidth) return '';
  const context = document.createElement('canvas').getContext('2d')!;
  context.drawImage(video, video.videoWidth / 2, video.videoHeight / 2, 1, 1, 0, 0, 1, 1);
  const [red, , blue] = context.getImageData(0, 0, 1, 1).data;
  return red! > 150 ? 'red' : blue! > 150 ? 'blue' : 'black';
}
