// Read by both the live Codex bridge (`codex-app-server-acp.mjs`) and the rollout parser (`session-record/sources/
// codex-jsonl.ts`): a change here changes Codex history too and bumps its `resumeVersion` (@@@version-knobs).
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isRenderableImage, mimeTypeFromName } from '../../../../core/src/shared/imageMime.mjs';

/**
 * Bigger files still get their row, just without the picture inline. The picture rides in the ACP stream as base64 and
 * again on every history replay, so the cap is what a thumbnail and the viewer need, not what a file can be.
 */
const VIEWED_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * A picture Codex looked at (`view_image`): its item gives only the file (Codex 0.167 a file URL), so the live bridge
 * and the record both read the bytes from it for the image block. Missing, oversized or unsupported files keep their
 * row without the picture.
 */
export function codexViewedImage(raw: string): { path: string; image: { type: 'image'; mimeType: string; data: string } | null } {
  const path = raw.startsWith('file:') ? fileURLToPath(raw) : raw;
  const mimeType = mimeTypeFromName(path);
  if (!mimeType || !isRenderableImage(path, mimeType)) return { path, image: null };
  try {
    if (statSync(path).size > VIEWED_IMAGE_MAX_BYTES) return { path, image: null };
    return { path, image: { type: 'image', mimeType, data: readFileSync(path).toString('base64') } };
  } catch {
    return { path, image: null };
  }
}
