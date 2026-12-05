/**
 * layoutCode — pure geometry for a CodeBlock.
 *
 * Moved here from core/layout/layout-code.ts so that layout constants,
 * CSS vars, and the renderer live in the same folder.
 *
 * Constants come from ./metrics (single source of truth).
 * Typography (line height) comes from the FontConfig passed in.
 */

import type { CodeLaidOut } from '@session-chat/core/layout/layout-types';
import { reserveHeight } from '@session-chat/core/layout/reserve-height';
import type { CodeBlock } from '@session-chat/core/markdown/document';
import type { FontConfig } from '@session-chat/core/measure/fonts';

/** Space under the last line (the header row is the space above the first). */
export const CODE_BLOCK_PAD_Y = 8;
const CODE_BLOCK_BORDER = 1;
/** The header row above the code: the language on the left, the copy button on the right (Code.tsx). It holds the
 * button (6px inset + 18px) so the button never sits over the first line. */
export const CODE_BLOCK_HEADER_H = 28;

export function layoutCode(
  block: CodeBlock,
  fonts: FontConfig,
  blockTop: number,
  effectiveWidth: number
): CodeLaidOut {
  const codeLineHeight = fonts.code.lineHeight;
  const rawLines = block.code.split('\n');

  const lines = rawLines.map((text, i) => ({
    top: CODE_BLOCK_HEADER_H + i * codeLineHeight,
    text,
  }));

  const height = reserveHeight({
    content: CODE_BLOCK_HEADER_H - CODE_BLOCK_PAD_Y + rawLines.length * codeLineHeight,
    padY: CODE_BLOCK_PAD_Y,
    border: CODE_BLOCK_BORDER,
  });

  return {
    kind: 'code',
    id: block.id,
    top: blockTop,
    height,
    contentWidth: effectiveWidth,
    lines,
    lang: block.lang,
  };
}
