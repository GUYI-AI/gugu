/** The fences drawn in place of their source. No parser here: turn planning reads it outside the browser. */
import { HTML_RENDER_LANGUAGE } from '../html-render/page';

export const FIGURES = ['mermaid', 'svg', HTML_RENDER_LANGUAGE] as const;
export type FigureKind = (typeof FIGURES)[number];

/** Whether the text opens such a fence: something the agent made to be looked at, not just said. */
export function drawsFigure(text: string): boolean {
  return FIGURE_FENCE.test(text);
}
const FIGURE_FENCE = new RegExp(`^[ \\t]*(?:\`{3,}|~{3,})[ \\t]*(?:${[...FIGURES, 'mmd'].join('|')})(?=\\s|$)`, 'm');
