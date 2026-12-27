import * as fs from 'node:fs';
import * as path from 'node:path';
import { nativeImage } from 'electron';
import { resolvesInside } from '@shared/extensions/path-containment';
import { windowAsker } from '../../../../foundation/server/window-calls';
import { screenOf } from '../../../../../shared/device-kind';
import { APP_ICON_PIXELS, ICON_PIXELS, MAX_ICON_BYTES, iconSizeRefusal, iconTypeRefusal } from '@shared/extensions/app-icon';

// The account owns the bundle and checks the path. Only the window has nativeImage
// on desktop. The privileged renderer only ever sees the host's re-encoded PNG.
export type AppIconResult = { dataUrl: string } | { reason: string; transient?: true };

/**
 * Returns a `data:image/png` URL of the host's own re-encoding, or a reason it
 * could not produce one. Never rejects for a bad file: a broken icon must not take down the
 * inventory read that lists every other extension.
 */
export async function renderAppIcon(
  rootDir: string,
  iconRelativePath: string,
  pixels = ICON_PIXELS
): Promise<AppIconResult> {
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

  const tooLarge = iconSizeRefusal(bytes.length);
  if (tooLarge) return { reason: tooLarge };
  try {
    const ask = windowAsker('appIcon');
    // Electron in Node mode still advertises its version, but only the window's process has nativeImage.
    if (!ask) return await encodeIcon(bytes, pixels, screenOf() === 'here' && process.versions.electron ? 'window' : 'server');
    const reply = await ask({ base64: bytes.toString('base64'), pixels }) as Partial<{ dataUrl: string; reason: string }> | null;
    if (typeof reply?.dataUrl === 'string' && reply.dataUrl.startsWith('data:image/png;base64,')) return { dataUrl: reply.dataUrl };
    if (typeof reply?.reason === 'string') return { reason: reply.reason };
    throw new Error('invalid window reply');
  } catch (error) {
    return { reason: `icon encoder unavailable: ${error instanceof Error ? error.message : String(error)}`, transient: true };
  }
}

/** Only the local account link can ask. No path or renderer operation is accepted. */
export async function answerAppIconCall(params: unknown): Promise<AppIconResult> {
  const { base64, pixels } = (params ?? {}) as { base64?: unknown; pixels?: unknown };
  if (typeof base64 !== 'string' || !base64 || base64.length > 4 * Math.ceil(MAX_ICON_BYTES / 3)
    || (pixels !== ICON_PIXELS && pixels !== APP_ICON_PIXELS)) return { reason: 'invalid icon request' };
  const bytes = Buffer.from(base64, 'base64');
  const tooLarge = iconSizeRefusal(bytes.length);
  if (tooLarge) return { reason: tooLarge };
  return encodeIcon(bytes, pixels, 'window');
}

async function encodeIcon(bytes: Buffer, pixels: number, local: 'window' | 'server'): Promise<AppIconResult> {
  const reencoded = await (local === 'window' ? electronPng : nodePng)(bytes, pixels);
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
