/**
 * Every element the React Markdown paints, as computed: a long message covering each construct, drawn as a chat bubble
 * (compact, `chat` trust) and as a file preview (comfortable, `document` trust). The snapshot is the drawn result —
 * box, type, colour, rhythm — so a change of renderer that moves a pixel shows up as a line of the diff.
 */
import { Markdown } from '@/components/markdown/Markdown';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@gugu/session-shared/markdown.css';
import '@renderer/lib/stores/app-state';

export const STYLE_SAMPLE = [
  '# Heading one',
  '## Heading two',
  '### Heading three',
  '#### Heading four',
  'Body text with **strong**, *emphasis*, ~~struck~~, `inlineCode()` and a [web link](https://example.com/docs).',
  'A second line in the same paragraph.',
  '',
  '- first item',
  '- second item with `code`',
  '  - nested item',
  '',
  '1. one',
  '2. two',
  '',
  '- [ ] open task',
  '- [x] done task',
  '',
  '> A quoted line.',
  '>',
  '> Second quoted paragraph.',
  '',
  '```ts',
  'const answer: number = 42;',
  'function twice(n: number) { return n * 2 }',
  '```',
  '',
  '```',
  'plain fenced block',
  '```',
  '',
  '| Left | Centre | Right |',
  '| :--- | :---: | ---: |',
  '| a | b | c |',
  '| longer cell text | 2 | 3 |',
  '',
  'Inline math $a^2 + b^2 = c^2$ and display math:',
  '',
  '$$',
  '\\int_0^1 x\\,dx = \\tfrac12',
  '$$',
  '',
  '---',
  '',
  'A footnote reference[^1].',
  '',
  '[^1]: The footnote text.',
].join('\n');

const PROPS = ['display', 'position', 'fontSize', 'lineHeight', 'fontWeight', 'fontStyle', 'fontFamily', 'color', 'backgroundColor',
  'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderRightWidth', 'borderTopColor', 'borderLeftColor', 'borderBottomColor', 'borderRadius',
  'listStyleType', 'listStylePosition', 'textAlign', 'whiteSpace', 'textDecorationLine', 'overflowX', 'overflowY', 'maxHeight', 'opacity'] as const;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach((cleanup) => cleanup()));

function mount(node: React.ReactNode, css: string) {
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = css;
  const root = createRoot(host);
  cleanups.push(() => { root.unmount(); host.remove(); });
  root.render(node);
  return host;
}

/** Each element with text or a box of its own, keyed by its tag path and the text it holds; rect relative to the body. */
function snapshot(host: HTMLElement): string[] {
  const body = host.querySelector<HTMLElement>('.gg-md')!;
  const origin = body.getBoundingClientRect();
  const lines: string[] = [];
  const walk = (element: Element, path: string) => {
    for (const child of element.children) {
      // Highlighter token spans and KaTeX's inner boxes are someone else's markup; their container is measured whole.
      if (child.closest('.katex') && !child.classList.contains('katex')) continue;
      if (child.closest('pre code') && child.tagName === 'SPAN') continue;
      if (child.tagName === 'svg' || child.closest('svg')) continue;
      const tag = child.tagName.toLowerCase();
      const here = `${path}>${tag}`;
      const style = getComputedStyle(child);
      const rect = child.getBoundingClientRect();
      const text = (child.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
      const values = PROPS.map((prop) => `${prop}=${style[prop]}`).join(' ');
      lines.push(`${here} "${text}" rect=${Math.round(rect.left - origin.left)},${Math.round(rect.top - origin.top)},${Math.round(rect.width)}x${Math.round(rect.height)} ${values}`);
      walk(child, here);
    }
  };
  walk(body, '.gg-md');
  return lines;
}

async function drawn(host: HTMLElement) {
  await until('code highlighted, math typeset, table drawn, link icons settled', () =>
    host.querySelector('.katex-display') !== null && host.querySelector('table') !== null
    && [...host.querySelectorAll<HTMLImageElement>('.gg-md-link-icon img')].every((img) => img.naturalWidth > 0 || img.closest('[data-failed]'))
    && [...host.querySelectorAll('pre code span')].some((span) => (span as HTMLElement).style.cssText.includes('shiki')));
  await new Promise((resolve) => setTimeout(resolve, 300));
}

it.each([
  ['chat-compact', 'chat' as const, 'compact' as const, 'position:fixed;top:0;left:0;width:520px;font-size:var(--font-prose);line-height:var(--lh-prose)'],
  ['document-comfortable', 'document' as const, 'comfortable' as const, 'position:fixed;top:0;left:0;width:720px'],
])('%s: every painted element keeps its computed style', async (name, trust, density, css) => {
  const host = mount(<Markdown trust={trust} density={density} hardBreaks={trust === 'chat'} content={STYLE_SAMPLE} />, css);
  await drawn(host);
  const lines = snapshot(host);
  expect(lines.length).toBeGreaterThan(40);
  // Written for a before/after diff of two builds (test-results/ is ignored by git at any depth).
  await commands.writeFile(`test-results/markdown-style-snapshot/${name}.txt`, `${lines.join('\n')}\n`);
});
