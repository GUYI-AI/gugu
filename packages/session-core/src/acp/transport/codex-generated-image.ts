// Read by both the live Codex bridge (`codex-app-server-acp.mjs`) and the rollout parser (`session-record/sources/
// codex-jsonl.ts`): a change here changes Codex history too and bumps its `resumeVersion` (@@@version-knobs).
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export const CODEX_IMAGE_TOOL = 'image_gen.imagegen';

// The session record serves up to 8 MiB of base64 characters per image.
const MAX_BYTES = 6 * 1024 * 1024;
const PNG_HEADER = Buffer.from('89504e470d0a1a0a', 'hex');

function imageBlock(bytes: Buffer) {
  const mimeType = bytes.subarray(0, 8).equals(PNG_HEADER) ? 'image/png'
    : bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? 'image/jpeg'
    : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp'
    : null;
  return mimeType ? { type: 'image' as const, mimeType, data: bytes.toString('base64') } : undefined;
}

export function codexGeneratedImage(result: unknown, savedPath: unknown, homes: readonly string[], threadId: string, callId: string) {
  if (typeof result === 'string' && result.length > 0 && result.length <= Math.ceil(MAX_BYTES / 3) * 4) {
    const bytes = Buffer.from(result, 'base64');
    const image = bytes.length <= MAX_BYTES ? imageBlock(bytes) : undefined;
    if (image) return image;
  }
  // Codex stores native artifacts under its own home, keyed by thread and call. The event's path alone grants no read.
  if (typeof savedPath !== 'string' || !isAbsolute(savedPath)
    || !/^[\w-]+$/.test(threadId) || !/^[\w-]+$/.test(callId)) return;
  const relative = join('generated_images', threadId, `${callId}.png`);
  const home = homes.find(candidate => resolve(savedPath) === resolve(candidate, relative));
  if (!home) return;
  return readArtifact(home, relative);
}

function readArtifact(home: string, relative: string) {
  try {
    const path = join(realpathSync(home), relative);
    if (realpathSync(path) !== path) return;
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > MAX_BYTES) return;
      const bytes = Buffer.allocUnsafe(stat.size);
      if (readSync(fd, bytes, 0, bytes.length, 0) === bytes.length) return imageBlock(bytes);
    } finally {
      closeSync(fd);
    }
  } catch {
    // A local artifact may have been removed, or the record may have been imported from another machine.
    return;
  }
}
