import { PROJECTION_VIDEO_CODEC } from '@shared/extensions/projection-protocol';

/** Bits a second the encoder spends on a picture that keeps changing; one that stands still costs nothing. */
const BITRATE = 6_000_000;
/**
 * How many pictures a second the encoder is told to expect: it gives each one BITRATE divided by this. One is in flight at a
 * time, so a link to another computer carries a few a second; told 30, it would give each a third of what is here and leave
 * a scrolling page blocky.
 */
const FRAMERATE = 10;
/** The codec level's largest picture (36 864 macroblocks). A larger one is scaled down. */
const MAX_PIXELS = 36_864 * 256;

/**
 * The document that turns still pictures into video with the browser's own encoder. It runs wherever the pictures are: a
 * hidden window of this app, or a page of a Gugu server's headless Chrome. Each stream is one viewer's: its first picture
 * and every change of size are key pictures, the others only what changed since the one before.
 */
export const PICTURE_ENCODER_HTML = `<!doctype html><meta charset="utf-8"><script>
const streams = new Map();
const base64 = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)); return btoa(text); };
window.guguEncode = async (id, mime, data) => {
  const picture = await createImageBitmap(await (await fetch('data:' + mime + ';base64,' + data)).blob());
  let stream = streams.get(id);
  if (!stream) streams.set(id, stream = { size: '', chunks: [], error: null });
  const scale = Math.min(1, Math.sqrt(${MAX_PIXELS} / (picture.width * picture.height)));
  // H.264 pictures have even sides: the odd pixel is cut off.
  const width = Math.max(2, Math.floor(picture.width * scale) & ~1), height = Math.max(2, Math.floor(picture.height * scale) & ~1);
  const key = stream.size !== width + 'x' + height;
  if (key) {
    stream.encoder?.close();
    stream.encoder = new VideoEncoder({
      output: chunk => { const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); stream.chunks.push({ bytes, key: chunk.type === 'key' }); },
      error: error => { stream.error = error; },
    });
    stream.encoder.configure({ codec: '${PROJECTION_VIDEO_CODEC}', width, height, bitrate: ${BITRATE}, framerate: ${FRAMERATE},
      latencyMode: 'realtime', avc: { format: 'annexb' } });
    stream.size = width + 'x' + height;
  }
  let source = picture;
  if (scale < 1 || picture.width < 2 || picture.height < 2) {
    source = new OffscreenCanvas(width, height);
    source.getContext('2d').drawImage(picture, 0, 0, width, height);
  }
  const frame = new VideoFrame(source, { timestamp: Math.round(performance.now() * 1000), visibleRect: { x: 0, y: 0, width, height } });
  picture.close();
  stream.encoder.encode(frame, { keyFrame: key });
  frame.close();
  await stream.encoder.flush();
  if (stream.error) throw stream.error;
  const chunk = stream.chunks.shift();
  if (!chunk) throw new Error('The encoder gave no picture');
  return { key: chunk.key, data: base64(chunk.bytes) };
};
window.guguEncodeClose = id => { const stream = streams.get(id); streams.delete(id); if (stream?.encoder && stream.encoder.state !== 'closed') stream.encoder.close(); };
</script>`;

export type EncodedPicture = { key: boolean; data: string };
/** A running encoder document. */
export type EncoderPage = { evaluate(expression: string): Promise<unknown>; close(): void };

/** One encoder document for all the streams of a process: opened for the first, closed with the last. */
export function pictureEncoder(open: () => Promise<EncoderPage>) {
  const streams = new Set<string>();
  let page: Promise<EncoderPage> | null = null;
  const drop = (gone: Promise<EncoderPage>) => {
    if (page === gone) page = null;
    void gone.then(held => held.close(), () => {});
  };
  return {
    async encode(stream: string, mime: string, data: string): Promise<EncodedPicture> {
      streams.add(stream);
      const current = page ??= open();
      try {
        return await (await current).evaluate(`guguEncode(${JSON.stringify(stream)}, ${JSON.stringify(mime)}, ${JSON.stringify(data)})`) as EncodedPicture;
      } catch (error) {
        // A page that failed (gone, or its encoder did) is not asked again: the next picture opens a new one.
        drop(current);
        throw error;
      }
    },
    close(stream: string): void {
      if (!streams.delete(stream) || !page) return;
      if (streams.size === 0) return drop(page);
      void page.then(held => held.evaluate(`guguEncodeClose(${JSON.stringify(stream)})`)).catch(() => {});
    },
  };
}
