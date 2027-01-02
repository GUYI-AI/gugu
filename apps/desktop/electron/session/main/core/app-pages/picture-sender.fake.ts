import type { ProjectionFrame } from '@shared/extensions/projection-protocol';
import type { PictureSender, PictureViewerEvent } from './picture-sender';

/** The video sender without a browser: what was drawn into which source's video, and who is connected to it. */
export function fakePictureSender() {
  const drawn: Array<ProjectionFrame & { source: string }> = [];
  const viewers = new Map<string, { source: string; on(event: PictureViewerEvent): void; answers: string[] }>();
  /** Holds draws back while set: each one waits to be let through. */
  const held: { hold: boolean; waiting: Array<() => void> } = { hold: false, waiting: [] };
  const sender: PictureSender = {
    draw(source, frame) {
      drawn.push({ ...frame, source });
      return held.hold ? new Promise<void>(resolve => held.waiting.push(resolve)) : Promise.resolve();
    },
    async join(source, viewer, _iceServers, on) {
      const answers: string[] = [];
      viewers.set(viewer, { source, on, answers });
      return { offer: 'offer', async answer(sdp) { answers.push(sdp); }, async ice() {}, leave: () => { viewers.delete(viewer); } };
    },
    end() {},
  };
  return { sender, drawn, viewers, held };
}

/** The one a test's `vi.mock('…/picture-sender-host')` hands out. */
export const pictures = fakePictureSender();
