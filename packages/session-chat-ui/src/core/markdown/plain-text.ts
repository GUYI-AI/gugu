/**
 * plain-text — extract a plain-text string from a Block.
 *
 * Used for a11y mirrors (sr-only) in message rows and for find-in-transcript.
 * Each block kind produces a human-readable string without markdown syntax or HTML.
 *
 * This module is PURE: no geometry, no pretext/fonts, no DOM imports.
 */

import type { Block } from './document';

export function blockPlainText(block: Block): string {
  switch (block.kind) {
    case 'html':
      return block.text;
    case 'math':
      return block.tex;
  }
}

/** Streaming groups of one paragraph meet at one hard break. */
export function blocksPlainText(blocks: readonly Block[]): string {
  return blocks.map((block, index) => {
    const gap = index === 0 ? '' : block.kind === 'html' && block.continuation ? '\n' : '\n\n';
    return gap + blockPlainText(block);
  }).join('');
}
