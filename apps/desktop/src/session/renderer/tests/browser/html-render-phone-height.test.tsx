import { Markdown } from '@/components/markdown/Markdown';
import { buildBubbleStyle } from '@/components/chat/messageBubbleStyle';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/components/chat/messageBubbleChrome.css';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@gugu/session-shared/markdown.css';
import '@renderer/lib/stores/app-state';

const cleanups: (() => void)[] = [];
const themeBefore = document.documentElement.dataset.theme;
afterEach(async () => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup());
  await cdp().send('Emulation.clearDeviceMetricsOverride');
  if (themeBefore) document.documentElement.dataset.theme = themeBefore;
  else delete document.documentElement.dataset.theme;
});

type Size = { width: number; height: number; lastBottom: number; scrollY: number };
function tablePage(viewportBody: boolean, count = 8) {
  const rows = Array.from({ length: count }, (_, index) => `<tr><td>Team ${index + 1}</td><td>Review ${index + 1}</td><td>Running</td></tr>`).join('');
  return `<style>body{margin:0}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 4px;border-bottom:1px solid var(--border)}${viewportBody ? 'html,body{height:100%;overflow:hidden}' : ''}</style><table><thead><tr><th>Team</th><th>Task</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>
<script>
const report=()=>parent.postMessage({probe:'table-size',width:innerWidth,height:document.documentElement.getBoundingClientRect().height,lastBottom:document.querySelector('tbody tr:last-child').getBoundingClientRect().bottom,scrollY},'*');
addEventListener('load',report);addEventListener('resize',report);addEventListener('scroll',report);
addEventListener('message',event=>{if(event.data==='table-scroll-bottom')scrollTo(0,document.documentElement.scrollHeight)});
</script>`;
}

async function tableBubble(width: number, theme: string, html: string) {
  await cdp().send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 1024, deviceScaleFactor: 1, mobile: false });
  await page.viewport(width, 844);
  document.documentElement.dataset.theme = theme;
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = `position:fixed;inset:0;overflow:auto;width:${width}px;background:var(--bg);color:var(--fg);padding:16px;box-sizing:border-box`;
  const root = createRoot(host);
  cleanups.push(() => { root.unmount(); host.remove(); });
  let size: Size | undefined;
  const read = (event: MessageEvent) => {
    if (event.data?.probe === 'table-size') size = event.data as Size;
  };
  window.addEventListener('message', read);
  cleanups.push(() => window.removeEventListener('message', read));
  root.render(<div style={{ containerType: 'inline-size' }}><div data-message-bubble style={buildBubbleStyle(false, false, true)}><Markdown trust="chat" content={`Before the report.\n\n\`\`\`html-render\n${html}\n\`\`\`\n\nAfter the report.`} /></div></div>);
  await until('synthetic table loaded', () => !!size);
  return { host, frame: host.querySelector('iframe')!, size: () => size! };
}

it.each([
  [347, 'light', false], [390, 'light', false], [347, 'dark', false], [390, 'dark', false],
  [347, 'light', true], [390, 'light', true], [347, 'dark', true], [390, 'dark', true],
] as const)('fits eight rows inline at %spx / %s / viewport body=%s', async (width, theme, viewportBody) => {
  const { host, frame, size } = await tableBubble(width, theme, tablePage(viewportBody));
  await until('the eight rows are visible without expanding', () => frame.clientHeight >= size().lastBottom);
  expect(frame.clientHeight).toBe(358);
  expect(host.clientWidth).toBe(width);
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await page.screenshot({ element: host, path: `.local/html-height/fixed-${width}-${theme}-${viewportBody}.png` });
});

it.each([347, 390])('keeps the long-page height cap and expanded frame scrolling at %spx', async width => {
  const { host, frame, size } = await tableBubble(width, 'dark', tablePage(false, 100));
  await until('long page stops at the inline limit', () => frame.clientHeight === 2000);
  expect(size().lastBottom).toBeGreaterThan(frame.clientHeight);
  host.style.setProperty('--bubble-agent', 'rgba(255, 255, 255, 0.06)'); // the phone's see-through bubble
  await page.elementLocator(host.querySelector<HTMLButtonElement>('.gg-md-html-render__expand')!).click();
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.matches(':popover-open')).toBe(true);
  expect(dialog.querySelector('iframe')).toBe(frame);
  expect(getComputedStyle(dialog).backgroundColor).toBe('rgb(15, 15, 15)');
  frame.contentWindow!.postMessage('table-scroll-bottom', '*');
  await until('the last row is reachable in the expanded page', () => size().scrollY > 0 && size().lastBottom <= frame.clientHeight);
  expect(frame.clientHeight).toBe(2000);
  await userEvent.keyboard('{Escape}');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it('puts the touch chart controls in separate rows, without changing mouse placement', async () => {
  const { host, frame } = await tableBubble(390, 'light', tablePage(false));
  const expand = host.querySelector<HTMLButtonElement>('.gg-md-html-render__expand')!;
  const rect = (node: Element) => node.getBoundingClientRect();
  expect(getComputedStyle(expand).position).toBe('absolute');
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: true });
  try {
    await until('touch pointer active', () => matchMedia('(pointer: coarse)').matches);
    expect(rect(expand).top - rect(frame).bottom).toBeCloseTo(4, 0);
    expect(rect(expand).right).toBeCloseTo(rect(frame).right, 0);
    const { right, top } = rect(expand);
    for (const [x, y] of [[right - 43, top - 11], [right - 1, top + 31]]) expect(document.elementFromPoint(x, y)).toBe(expand);
    await page.elementLocator(expand).click();
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const close = dialog.querySelector<HTMLButtonElement>('.gg-md-page-close')!;
    expect([rect(close).width, rect(close).height]).toEqual([44, 44]);
    expect(rect(close.querySelector('svg')!).width).toBe(20);
    expect(getComputedStyle(close).opacity).toBe('1');
    expect(rect(frame).top - rect(close).top).toBe(44);
    expect(rect(close).right).toBeCloseTo(rect(frame).right, 0);
    await page.elementLocator(close).click();
    expect(dialog.matches(':popover-open')).toBe(false);
  } finally {
    await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: false });
  }
});
