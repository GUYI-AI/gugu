/**
 * document — the transcript's parsed markdown (output of core/markdown/parse.ts).
 *
 * Text of every kind is an `html` block: sanitized markup from the shared dialect
 * (@gugu/session-shared/markdown/dialect), styled by the shared `.gg-md` typography
 * and measured in the DOM. A fence that is drawn (a diagram, a figure, a page) is an
 * `html` block of its own, holding the box the shared pipeline leaves for it
 * (core/markdown/figures.ts). Display math keeps a kind of its own: its box is the
 * typeset formula's.
 *
 * This module is PURE: no geometry, no DOM imports.
 */

/** Stable ID format: `${messageId}#${blockIndex}` */
export type BlockId = string;

/** A run of top-level markdown nodes rendered as sanitized HTML. */
export type HtmlBlock = {
  kind: 'html';
  id: BlockId;
  html: string;
  /** What a reader sees, for screen readers and find-in-transcript. */
  text: string;
  /** Reuse the mounted paragraph and measure the appended lines in batches, all within this block. */
  paragraph?: { start: HtmlBlock; inline: string; groups: readonly string[] };
  /** A literal `**` is still waiting for its closing pair (streaming holds the block back). */
  pendingStrong?: boolean;
  /** Headings read as body text (reasoning rows). */
  flat?: boolean;
  /** The chat files its pills link (`gugu-file://…`): the host reads them when the block is shown (`onFileLinksShown`). */
  fileLinks?: readonly string[];
  /**
   * Width kept free at the end of the last line (a bubble's reply mark sits there), or a line of its own when the block
   * does not end in text. Measured and painted alike (`applyTailRoom`).
   */
  tailRoom?: number;
  /**
   * The block is one drawn fence, and this its source. A page's box is as tall as the page last reported
   * (`caches.htmlRenderHeight`), so its block is measured again when it reports.
   */
  figure?: { kind: 'mermaid' | 'svg' | 'html-render'; source: string };
};

/**
 * A display LaTeX block (`$$…$$`), typeset by KaTeX in display mode.
 *
 * Its height cannot be derived from a formula — it depends on the real typeset
 * result (script depth, fraction nesting, delimiter growth): the measurement
 * tier typesets it offscreen and reports the exact box.
 */
export type MathBlock = {
  kind: 'math';
  id: BlockId;
  /** Raw LaTeX source text. */
  tex: string;
};

export type Block = HtmlBlock | MathBlock;
