import * as fs from 'node:fs';
import * as path from 'node:path';
import { nativeImage } from 'electron';
import { resolvesInside } from '@main/core/extensions/path-containment';
import { ICON_PIXELS, iconSizeRefusal, iconTypeRefusal } from '@shared/extensions/app-icon';

/**
 * Turns an extension's declared icon file into pixels the host produced itself.
 *
 * The hard part was never reading the field. Host chrome — the tab strip, the
 * 「+」menu, settings — renders in gugu's own privileged renderer, which has no
 * `gugu-ext://` handler (that scheme is registered per extension session) and
 * must not be pointed at extension-supplied bytes. So the bytes never travel:
 * main decodes the file with Electron's own decoder and **re-encodes** it, and
 * what the renderer receives is a PNG this process wrote. A crafted file that
 * happens to be a polyglot, or is not an image at all, does not survive a
 * decode/encode round trip — it fails to decode and the extension keeps the
 * generic mark.
 *
 * What may be an icon, how large, and at what size it is drawn are shared with the
 * phone, which re-encodes the same way in its gugu page (app-icon.ts). Refs #2374.
 *
 * A gugu server is this code without Electron: its nativeImage decodes nothing (headless electron-shim.ts), so there
 * the decode/encode round trip is sharp's, as the server's image previews are (core local/files/nodeImagePreview).
 */

export interface ExtensionIconFailure {
  reason: string;
}

/**
 * Returns a `data:image/png` URL of the host's own re-encoding, or a reason it
 * could not produce one. Never rejects for a bad file: a broken icon must not take down the
 * inventory read that lists every other extension.
 */
export async function renderExtensionIcon(
  rootDir: string,
  iconRelativePath: string,
  pixels = ICON_PIXELS
): Promise<{ dataUrl: string } | ExtensionIconFailure> {
  const wrongType = iconTypeRefusal(iconRelativePath);
  if (wrongType) return { reason: wrongType };

  // Checked with the same primitive as every other extension-supplied path: a
  // manifest is input, and neither `..` nor a symlink in it may reach the rest
  // of the user's disk.
  const resolved = resolvesInside(path.resolve(rootDir), iconRelativePath);
  if (resolved === null) return { reason: 'icon path escapes the extension bundle' };

  let bytes: Buffer;
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { reason: 'icon is not a file' };
    const tooLarge = iconSizeRefusal(stat.size);
    if (tooLarge) return { reason: tooLarge };
    bytes = fs.readFileSync(resolved);
  } catch {
    return { reason: 'icon file is missing or unreadable' };
  }

  const reencoded = await (process.versions.electron ? electronPng : nodePng)(bytes, pixels);
  if (!reencoded) return { reason: 'icon is not an image the host can decode' };
  if (reencoded.length === 0) return { reason: 'icon could not be re-encoded' };
  return { dataUrl: `data:image/png;base64,${reencoded.toString('base64')}` };
}

/** Electron's decoder; null when it cannot decode the bytes. */
async function electronPng(bytes: Buffer, pixels: number): Promise<Buffer | null> {
  const image = nativeImage.createFromBuffer(bytes);
  return image.isEmpty() ? null : image.resize({ width: pixels, height: pixels, quality: 'best' }).toPNG();
}

/** sharp (libvips), loaded with the first icon; null when it cannot decode the bytes. Never in Electron (nodeImagePreview.ts). */
async function nodePng(bytes: Buffer, pixels: number): Promise<Buffer | null> {
  const { default: sharp } = await import('sharp');
  return sharp(bytes).resize(pixels, pixels, { fit: 'fill' }).png().toBuffer().catch(() => null);
}
