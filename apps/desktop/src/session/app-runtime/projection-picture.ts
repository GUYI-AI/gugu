import { PROJECTION_VIDEO_CODEC, type ProjectionFrame, type ProjectionVideoFrame } from '@shared/extensions/projection-protocol';
import { browserWatchRefusal } from '@shared/browser-page-feedback';

/**
 * What a viewer is sent, as something to draw: a still from this computer, or the next picture of another computer's
 * video. Video pictures are decoded one at a time, in the order sent, each building on the one before.
 */
export function pictureDecoder() {
  let decoder: VideoDecoder | null = null;
  let waiting: { resolve(picture: VideoFrame): void; reject(error: Error): void } | null = null;
  let closed = false;
  let last = 0;
  const fail = (error: Error) => { waiting?.reject(error); waiting = null; };
  const video = (next: ProjectionVideoFrame) => new Promise<VideoFrame>((resolve, reject) => {
    if (closed) throw new Error('The picture is closed');
    // Apple's WebKit decodes video in a page from iOS 16.4.
    if (typeof VideoDecoder === 'undefined') throw new Error(browserWatchRefusal(document.documentElement.lang || navigator.language, 'needsNewerSystem'));
    if (!decoder || decoder.state === 'closed') {
      decoder = new VideoDecoder({
        output: picture => { if (waiting) waiting.resolve(picture); else picture.close(); waiting = null; },
        error: fail,
      });
    }
    if (!next.key && next.follows !== last) throw new Error('A picture of the video was lost');
    last = next.sequence;
    // A key picture starts the stream over, possibly at another size.
    if (next.key) decoder.configure({ codec: PROJECTION_VIDEO_CODEC, optimizeForLatency: true });
    waiting = { resolve, reject };
    decoder.decode(new EncodedVideoChunk({ type: next.key ? 'key' : 'delta', timestamp: next.sequence,
      data: Uint8Array.from(atob(next.data), byte => byte.charCodeAt(0)) }));
  });
  return {
    async decode(next: ProjectionFrame | ProjectionVideoFrame): Promise<HTMLImageElement | VideoFrame> {
      if (next.mime === 'video/h264') return video(next);
      const still = new Image();
      still.src = `data:${next.mime};base64,${next.data}`;
      await still.decode();
      return still;
    },
    close(): void {
      closed = true;
      if (decoder && decoder.state !== 'closed') decoder.close();
      fail(new Error('The picture is closed'));
    },
  };
}
