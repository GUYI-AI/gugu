/**
 * A code block taller than its cap scrolls inside one element both ways, so its horizontal scrollbar sits at the
 * bottom of the visible box rather than at the end of the code: through the real Markdown and CSS, the body is the
 * scroller on both axes and the `pre` inside it never scrolls on its own. A short block does not scroll at all.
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

const drawn = (host: HTMLElement, lines: number) => () =>
  host.querySelectorAll('[data-streamdown="code-block-body"] pre code > span').length === lines;

it('scrolls a tall, wide block sideways from its first line', async () => {
  const wide = 'x'.repeat(320);
  const code = Array.from({ length: 80 }, (_, i) => (i % 10 === 3 ? `${i} ${wide}` : `line ${i}`)).join('\n');
  const host = bubble('```text\n' + code + '\n```');
  await until('the long code block is drawn', drawn(host, 80));
  const body = host.querySelector<HTMLElement>('[data-streamdown="code-block-body"]')!;
  const pre = body.querySelector('pre')!;

  expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
  expect(body.scrollWidth).toBeGreaterThan(body.clientWidth);
  pre.scrollLeft = 200;
  expect(pre.scrollLeft).toBe(0);
  expect(body.scrollTop).toBe(0);
  body.scrollLeft = 200;
  expect(body.scrollLeft).toBe(200);
});

it('leaves a short block unscrolled', async () => {
  const host = bubble('```bash\nls -la\n```');
  await until('the short code block is drawn', drawn(host, 1));
  const body = host.querySelector<HTMLElement>('[data-streamdown="code-block-body"]')!;
  expect(body.scrollHeight).toBe(body.clientHeight);
  expect(body.scrollWidth).toBe(body.clientWidth);
});
