/**
 * A code block taller than its cap scrolls inside one element both ways, so its horizontal scrollbar sits at the
 * bottom of the visible box rather than at the end of the code: through the real Markdown and CSS, the `pre` is the
 * scroller on both axes and the block around it never scrolls. A short block does not scroll at all.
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

function bubble(content: string) {
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;top:0;left:0;display:inline-block;max-width:480px;padding:8px';
  const root = createRoot(host);
  cleanups.push(() => { root.unmount(); host.remove(); });
  root.render(<Markdown trust="chat" hardBreaks content={content} />);
  return host;
}

const drawn = (host: HTMLElement, lines: number) => () => {
  const code = host.querySelector('.gg-md-code pre code');
  return !!code && code.textContent.replace(/\n$/, '').split('\n').length === lines;
};

it('scrolls a tall, wide block sideways from its first line', async () => {
  const wide = 'x'.repeat(320);
  const code = Array.from({ length: 80 }, (_, i) => (i % 10 === 3 ? `${i} ${wide}` : `line ${i}`)).join('\n');
  const host = bubble('```text\n' + code + '\n```');
  await until('the long code block is drawn', drawn(host, 80));
  const block = host.querySelector<HTMLElement>('.gg-md-code')!;
  const pre = block.querySelector('pre')!;

  // The `pre` is the block's one scroller, both ways: nothing around it scrolls, and the bubble is no wider for it.
  expect(pre.scrollHeight).toBeGreaterThan(pre.clientHeight);
  expect(pre.scrollWidth).toBeGreaterThan(pre.clientWidth);
  expect(block.scrollWidth).toBe(block.clientWidth);
  expect(block.scrollHeight).toBe(block.clientHeight);
  expect(host.getBoundingClientRect().width).toBeLessThanOrEqual(480);
  expect(pre.scrollTop).toBe(0);
  pre.scrollLeft = 200;
  expect(pre.scrollLeft).toBe(200);
});

it('leaves a short block unscrolled', async () => {
  const host = bubble('```bash\nls -la\n```');
  await until('the short code block is drawn', drawn(host, 1));
  const pre = host.querySelector<HTMLElement>('.gg-md-code pre')!;
  expect(pre.scrollHeight).toBe(pre.clientHeight);
  expect(pre.scrollWidth).toBe(pre.clientWidth);
});
