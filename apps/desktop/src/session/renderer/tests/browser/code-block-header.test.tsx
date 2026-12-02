/**
 * A code block's header row, through the real Markdown and CSS: the language on the left (`text` when the fence
 * names none), the copy button on the right, shown only while the pointer is on the block, and never over the code.
 */
import { Markdown } from '@/components/markdown/Markdown';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vitest/browser';
import { afterEach, expect, it } from 'vitest';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@gugu/session-shared/markdown.css';
// project-selectors / open-web-link read the store through app-state-ref, which app-state binds when it loads.
import '@renderer/lib/stores/app-state';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach(cleanup => cleanup()));

function bubble(content: string) {
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;top:0;left:0;display:inline-block;max-width:480px;padding:8px';
  const away = document.body.appendChild(document.createElement('div'));
  away.style.cssText = 'position:fixed;top:600px;left:0;width:40px;height:40px';
  const root = createRoot(host);
  cleanups.push(() => { root.unmount(); host.remove(); away.remove(); });
  root.render(<Markdown trust="chat" hardBreaks content={content} />);
  return { host, away };
}

const part = (host: HTMLElement, name: string) => host.querySelector<HTMLElement>(`[data-streamdown="${name}"]`)!;
const opacity = (el: HTMLElement) => Number(getComputedStyle(el).opacity);

it.each([
  ['```bash\nls -la\n```', 'bash'],
  ['```\nmkdir -p /root/.ssh && echo ok\n```', 'text'],
])('labels %j as %s and shows its copy button only on hover, above the code', async (content, label) => {
  const { host, away } = bubble(content);
  await until('the code block is drawn', () => !!host.querySelector('[data-streamdown="code-block-body"] pre code > span'));
  // Read each part when it is used: Streamdown swaps its plain body for the highlighted one once the highlighter
  // loads, so a body element held from earlier can be a detached node with an all-zero box.
  // textContent, not innerText: innerText reads '' while the block is not yet painted (`content-visibility: auto`).
  await until(`the header reads ${label}`, () => part(host, 'code-block-header').textContent?.trim() === label);
  await userEvent.hover(away);
  await until('the copy button is hidden off the block', () => opacity(part(host, 'code-block-actions')) === 0);

  await userEvent.hover(part(host, 'code-block'));
  await until('the copy button shows on hover', () => opacity(part(host, 'code-block-actions')) === 1);
  // In the header row, not over the code: the button ends above the body's top edge.
  const actions = part(host, 'code-block-actions').getBoundingClientRect();
  const body = part(host, 'code-block-body');
  expect(body.isConnected).toBe(true);
  expect(actions.bottom).toBeLessThanOrEqual(body.getBoundingClientRect().top);
  expect(part(host, 'code-block-header').getBoundingClientRect().height).toBeGreaterThanOrEqual(actions.height);
});
