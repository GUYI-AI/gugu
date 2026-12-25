/**
 * Shiki token → DOM helpers.
 *
 * Imperatively write syntax-highlighted tokens into pre-existing DOM elements.
 * Shared by Execute.tsx and Diff.tsx so the highlighting logic is not duplicated.
 */

export type CodeToken = {
  content: string;
  htmlStyle?: Record<string, string>;
};

/**
 * Replace the children of `el` with the provided token array.
 * Plain tokens become text nodes; tokens with `htmlStyle` become styled spans.
 */
export function applyTokensToElement(el: HTMLElement, tokens: CodeToken[]): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  for (const tok of tokens) {
    if (!tok.content) continue;
    if (!tok.htmlStyle) {
      el.appendChild(document.createTextNode(tok.content));
    } else {
      const span = document.createElement('span');
      span.textContent = tok.content;
      for (const [prop, val] of Object.entries(tok.htmlStyle)) {
        span.style.setProperty(prop, val);
      }
      el.appendChild(span);
    }
  }
}
