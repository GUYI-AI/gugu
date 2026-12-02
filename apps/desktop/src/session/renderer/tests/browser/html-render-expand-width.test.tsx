import { Markdown } from '@/components/markdown/Markdown';
import { buildBubbleStyle } from '@/components/chat/messageBubbleStyle';
import { HTML_RENDER_BUBBLE_WIDTH } from '@gugu/session-chat-ui/html-render';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@gugu/session-shared/markdown.css';
import '@renderer/lib/stores/app-state';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach(cleanup => cleanup()));

function chart(width: number, html: string) {
  return message(width, `Chart\n\n\`\`\`html-render\n${html}\n\`\`\``);
}

function message(width: number, content: string) {
  const column = document.body.appendChild(document.createElement('div'));
  column.style.cssText = `position:fixed;inset:0;width:${width}px;container-type:inline-size;color:var(--foreground)`;
  const root = createRoot(column);
  root.render(<div style={buildBubbleStyle(false, false, false)}><Markdown trust="chat" content={content} /></div>);
  cleanups.push(() => { root.unmount(); column.remove(); });
  return column;
}

it('opens a visible large modal by a real pointer click, then closes by Escape', async () => {
  const column = chart(600, '<div style="height:220px">Organization chart</div>');
  await until('the chart is drawn', () => !!column.querySelector('iframe'));
  const button = column.querySelector<HTMLButtonElement>('.gg-md-html-render__expand')!;
  await page.elementLocator(button).click();
  await until('the expanded chart is drawn', () => !!document.querySelector('[role="dialog"] iframe'));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const rect = dialog.getBoundingClientRect();
  expect(getComputedStyle(dialog.parentElement!).position).toBe('fixed');
  expect(rect.width).toBeGreaterThan(HTML_RENDER_BUBBLE_WIDTH);
  expect(rect.left).toBeGreaterThanOrEqual(0);
  expect(rect.right).toBeLessThanOrEqual(innerWidth);
  await userEvent.keyboard('{Escape}');
  await until('the dialog closes', () => !document.querySelector('[role="dialog"]'));
  expect(document.activeElement).toBe(button);
});

it.each([
  ['empty source', '```html-render\n\n```', 'html-render'],
  ['plain prose', '```html-render\nThis is plain English.\n```', 'This is plain English.'],
  ['unknown header words', '```html-render for a chart\n<div>chart</div>\n```', 'for a chart'],
  ['invalid height', '```html-render height=abc\n<div>chart</div>\n```', 'height=abc'],
])('shows %s as ordinary code with its original text', async (_name, content, expected) => {
  const column = message(600, content);
  await until('the source code is visible', () => !!column.querySelector('pre'));
  expect(column.querySelector('pre')!.textContent).toContain(expected);
  expect(column.querySelector('iframe')).toBeNull();
  expect(column.querySelector('.gg-md-html-render__expand')).toBeNull();
});

it('keeps both quoted info lines visible when prose follows html-render without a body', async () => {
  const column = message(600, '**Before**\n> ```html-render for a chart or page\n\n**After**\n> ```html-render for a chart, a status table');
  await until('both quoted sources are drawn', () => column.querySelectorAll('pre').length === 2);
  const sources = [...column.querySelectorAll('pre')].map(pre => pre.textContent);
  expect(sources).toEqual(expect.arrayContaining([expect.stringContaining('for a chart or page'), expect.stringContaining('for a chart, a status table')]));
  expect(column.querySelector('iframe')).toBeNull();
});

it.each([260, 600])('uses the preview width inside a %spx column and makes wide content reachable', async width => {
  let measured: { viewport: number; scroll: number; left: number } | undefined;
  const onMessage = (event: MessageEvent) => { if (event.data?.probe === 'wide-chart') measured = event.data; };
  window.addEventListener('message', onMessage);
  cleanups.push(() => window.removeEventListener('message', onMessage));
  const column = chart(width, `<div style="width:720px;height:120px">Start <span style="float:right">Right edge</span></div>
<script>addEventListener('load',()=>{scrollTo(1000,0);parent.postMessage({probe:'wide-chart',viewport:innerWidth,scroll:document.documentElement.scrollWidth,left:scrollX},'*')})</script>`);
  await until('the wide chart reports', () => !!measured);
  const frame = column.querySelector('iframe')!;
  expect(frame.getBoundingClientRect().width).toBe(Math.min(HTML_RENDER_BUBBLE_WIDTH, width - 24));
  expect(measured!.viewport).toBe(frame.clientWidth);
  expect(measured!.scroll).toBeGreaterThan(measured!.viewport);
  expect(measured!.left).toBeGreaterThan(0);
  expect(column.scrollWidth).toBe(width);
});
