/**
 * Every code block carries its copy button, a chat message's too. A chat bubble is as wide as its longest line, so the
 * button must sit in the header row beside the language and never over the code: through the real Markdown and CSS, in
 * a shrink-to-fit bubble, the button does not cross any code line, and a one-word block keeps its language readable.
 */
import { Markdown } from '@/components/markdown/Markdown';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@gugu/session-shared/markdown.css';
// project-selectors / open-web-link read the store through app-state-ref, which app-state binds when it loads;
// this test loaded app-state only through them, so load it here as before.
import '@renderer/lib/stores/app-state';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach(cleanup => cleanup()));

/** A bubble as the chat draws one: as wide as its content, up to a cap. */
function bubble(content: string) {
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;top:0;left:0;display:inline-block;max-width:480px;padding:8px';
  const root = createRoot(host);
  cleanups.push(() => { root.unmount(); host.remove(); });
  root.render(<Markdown trust="chat" hardBreaks content={content} />);
  return host;
}

const crosses = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

it('keeps the copy button off every code line of a chat bubble', async () => {
  const host = bubble('Copy this:\n```python\nprint("hello from code-copy")\ntotal = sum(range(10))\n```');
  await until('the code block is coloured and its copy button drawn', () => host.querySelector('.gg-md-code pre code span[style*="--shiki-light"]') !== null && host.querySelector('.gg-md-code [data-gg-copy][aria-label]') !== null);
  const button = host.querySelector('.gg-md-code [data-gg-copy]')!.getBoundingClientRect();
  expect(button.width).toBeGreaterThan(0);
  // Each drawn line box of the code (its tokens are spans, one line may be several).
  const code = document.createRange();
  code.selectNodeContents(host.querySelector('.gg-md-code pre code')!);
  const lines = [...code.getClientRects()];
  expect(lines.length).toBeGreaterThanOrEqual(2);
  for (const line of lines) expect(crosses(button, line), JSON.stringify(line)).toBe(false);
});

it('leaves a one-word block its language beside the button', async () => {
  const host = bubble('```bash\nls\n```');
  await until('the code block and its copy button are drawn', () => host.querySelector('.gg-md-code [data-gg-copy][aria-label]') !== null);
  const header = host.querySelector('.gg-md-code-head')!;
  const label = document.createRange();
  label.selectNodeContents(header.querySelector('span')!);
  const button = host.querySelector('.gg-md-code [data-gg-copy]')!.getBoundingClientRect();
  expect(label.getBoundingClientRect().width).toBeGreaterThan(0);
  expect(header.textContent).toContain('bash');
  expect(crosses(button, label.getBoundingClientRect())).toBe(false);
});
