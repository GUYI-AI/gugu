import { loadFor, loadOnce } from '../loadOnce';
import { bytesToBase64 } from '@shared/lib/base64';
import { compressImage } from './compressImage';

const screenshots = new WeakMap<File, () => Promise<File>>();
const previews = new WeakMap<File, Promise<string>>();
export function screenshotPreview(file: File): Promise<string> {
  return loadFor(previews, file, () =>
    file.arrayBuffer().then(bytes => `data:${file.type};base64,${bytesToBase64(new Uint8Array(bytes))}`));
}

/** Only clipboard PNG/JPEG screenshots are made smaller; picked and dropped files keep their bytes. */
export function registerPastedScreenshot(file: File): void {
  if (/^image\/(png|jpeg)$/i.test(file.type) && !screenshots.has(file)) screenshots.set(file, loadOnce(() => compressImage(file)));
}
export const isPastedScreenshot = (file: File): boolean => screenshots.has(file);

/** Kept on the source File so draft hand-off and ordinary retries reuse the exact encoded bytes. */
export function selectedScreenshot(file: File): Promise<File> {
  return screenshots.get(file)?.() ?? Promise.resolve(file);
}
