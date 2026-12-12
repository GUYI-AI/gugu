import { bytesToBase64 } from '@shared/lib/base64';
import { compressImage } from './compressImage';

const screenshots = new WeakMap<File, { compressed?: Promise<File> }>();
const previews = new WeakMap<File, Promise<string>>();
export function screenshotPreview(file: File): Promise<string> {
  let preview = previews.get(file);
  if (!preview) {
    preview = file.arrayBuffer().then(bytes => `data:${file.type};base64,${bytesToBase64(new Uint8Array(bytes))}`);
    previews.set(file, preview);
  }
  return preview;
}

/** Only clipboard PNG/JPEG screenshots are made smaller; picked and dropped files keep their bytes. */
export function registerPastedScreenshot(file: File): void {
  if (/^image\/(png|jpeg)$/i.test(file.type) && !screenshots.has(file)) screenshots.set(file, {});
}
export const isPastedScreenshot = (file: File): boolean => screenshots.has(file);

/** Kept on the source File so draft hand-off and ordinary retries reuse the exact encoded bytes. */
export function selectedScreenshot(file: File): Promise<File> {
  const image = screenshots.get(file);
  if (!image) return Promise.resolve(file);
  return image.compressed ??= compressImage(file);
}
