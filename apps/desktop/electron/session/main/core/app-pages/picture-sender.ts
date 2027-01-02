import type { ProjectionFrame } from '@shared/extensions/projection-protocol';
import { log } from '@main/lib/logger';
import { PICTURE_SENDER_SCRIPT } from '@shared/extensions/picture-sender-page';

/** A blank page of a browser on this computer, which the sender script runs in. */
export type PictureSenderPage = { run(expression: string): Promise<unknown>; close(): void };

export type PictureViewerEvent = { candidate: RTCIceCandidateInit } | { shown: number } | { failed: true }
  | { route: 'direct' | 'relay' };

/** One viewer's peer connection. */
export type PictureViewerLink = {
  offer: string;
  answer(sdp: string): Promise<void>;
  ice(candidate: RTCIceCandidateInit): Promise<void>;
  leave(): void;
};

export interface PictureSender {
  /** Send this frame of `source` to its viewers; settles once it is drawn. */
  draw(source: string, frame: ProjectionFrame): Promise<void>;
  join(source: string, viewer: string, iceServers: RTCIceServer[], on: (event: PictureViewerEvent) => void): Promise<PictureViewerLink>;
  /** `source` ended: its viewers' connections end with it. */
  end(source: string): void;
}

/**
 * The one video sender of this process (@@@picture-video). Its page is opened for the first picture and kept; when the
 * page is lost its viewers are told their connection failed, and the next picture opens a new one.
 */
export function createPictureSender(open: () => Promise<PictureSenderPage>): PictureSender {
  let current: Promise<PictureSenderPage> | null = null;
  const listeners = new Map<string, (event: PictureViewerEvent) => void>();
  const lost = (page: Promise<PictureSenderPage>, error: unknown) => {
    if (current !== page) return;
    current = null;
    log.warn('The picture sender page was lost', { error: String(error) });
    void page.then(opened => opened.close(), () => {});
    for (const [viewer, on] of listeners) { listeners.delete(viewer); on({ failed: true }); }
  };
  const hear = async (page: Promise<PictureSenderPage>) => {
    const opened = await page;
    while (current === page) {
      const events = await opened.run('window.guguPictures.next()') as Array<{ viewer: string } & PictureViewerEvent>;
      for (const { viewer, ...event } of events) listeners.get(viewer)?.(event);
    }
  };
  const ready = () => {
    if (current) return current;
    const page: Promise<PictureSenderPage> = open().then(async opened => {
      await opened.run(PICTURE_SENDER_SCRIPT);
      return opened;
    });
    current = page;
    void hear(page).catch(error => lost(page, error));
    return page;
  };
  const call = async (method: string, ...args: unknown[]) =>
    (await ready()).run(`window.guguPictures.${method}(${args.map(arg => JSON.stringify(arg)).join(',')})`);
  return {
    async draw(source, { data, ...frame }) { await call('draw', source, frame, data); },
    async join(source, viewer, iceServers, on) {
      listeners.set(viewer, on);
      let offer: string;
      try { offer = await call('offer', source, viewer, iceServers) as string; }
      catch (error) { listeners.delete(viewer); throw error; }
      return {
        offer,
        async answer(sdp) { await call('answer', viewer, sdp); },
        async ice(candidate) { await call('ice', viewer, candidate); },
        leave() {
          if (!listeners.delete(viewer) || !current) return;
          void call('leave', viewer).catch(() => {});
        },
      };
    },
    end(source) { if (current) void call('close', source).catch(() => {}); },
  };
}
