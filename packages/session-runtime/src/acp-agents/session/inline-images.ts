/**
 * Pictures placed in the person's words. The composer writes each one where it was put, as an image naming its folder
 * file (`![Image 1](gugu-file://<id>)`); the host attaches the picture read from that file (`fileItemId`). Here the
 * words are cut right after each such link and the picture goes there, so an engine that takes images reads text,
 * picture, text in the order the person wrote them. The link itself stays in the words: it still names the file the
 * agent can fetch or point at. A link whose picture is not sent as an image (an engine that takes none) stays as written.
 */

import { fileImageLinks } from '@gugu/session-core/acp/inline-file-images';

export type InlinePromptPart = { text: string } | { image: number };

/** The words cut after their pictures, or null when none of them is a picture sent as an image (keep the usual layout). */
export function inlinePromptParts(text: string, imageOf: (itemId: string) => number | null): InlinePromptPart[] | null {
  const parts: InlinePromptPart[] = [];
  const used = new Set<number>();
  let cursor = 0;
  for (const link of fileImageLinks(text)) {
    const image = imageOf(link.itemId);
    if (image === null || used.has(image)) continue;
    used.add(image);
    const end = link.index + link.length;
    parts.push({ text: text.slice(cursor, end) }, { image });
    cursor = end;
  }
  if (used.size === 0) return null;
  if (text.slice(cursor).trim()) parts.push({ text: text.slice(cursor) });
  return parts;
}
