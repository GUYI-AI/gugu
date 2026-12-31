import { Markdown } from '@/components/markdown/Markdown';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@gugu/session-shared/markdown.css';
import '@renderer/lib/stores/app-state';

const cleanups: (() => void)[] = [];
afterEach(async () => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup());
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: false });
});

/** Vitest runs the app in a same-origin, sometimes scaled, outer test iframe. */
function outer(x: number, y: number) {
  const runner = window.frameElement?.getBoundingClientRect();
  return runner ? { x: runner.left + x * runner.width / innerWidth, y: runner.top + y * runner.height / innerHeight } : { x, y };
}
const mouse = (type: string, x: number, y: number, more: Record<string, unknown> = {}) =>
  cdp().send('Input.dispatchMouseEvent', { type: type as 'mouseMoved', ...outer(x, y), ...more });
const wheel = (x: number, y: number, deltaY: number, modifiers = 0) => mouse('mouseWheel', x, y, { deltaX: 0, deltaY, modifiers });
const touch = (type: string, points: [number, number][]) =>
  cdp().send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: points.map(([x, y], id) => ({ ...outer(x, y), id })) });

const PAGE = `<div style="height:300px;background:linear-gradient(90deg,var(--c1),var(--c2))">chart</div>`;

async function enlarged(html = PAGE) {
  await page.viewport(900, 700);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;inset:0;overflow:auto;background:var(--bg);color:var(--fg);padding:16px';
  const root = createRoot(host);
  cleanups.push(() => { root.unmount(); host.remove(); });
  root.render(<Markdown trust="chat" content={`\`\`\`html-render\n${html}\n\`\`\``} />);
  await until('the page is mounted and sized', () => (host.querySelector('iframe')?.clientHeight ?? 0) > 200);
  host.querySelector<HTMLButtonElement>('.gg-md-html-render__expand')!.click();
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  const frame = dialog.querySelector('iframe')!;
  const scale = () => new DOMMatrix(getComputedStyle(frame).transform).a;
  const centre = () => {
    const box = dialog.getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height / 2] as const;
  };
  return { host, dialog, frame, scale, centre };
}

it('zooms with the wheel and Ctrl+wheel over the sandboxed page, drags it, and resets', async () => {
  const { host, dialog, frame, scale, centre } = await enlarged();
  let [x, y] = centre();
  await wheel(x, y, -100);
  await until('a plain wheel zoomed, as over a picture', () => scale() > 1);
  const once = scale();
  await wheel(x, y, -100, 2);
  await until('Ctrl+wheel zoomed further', () => scale() > once);

  [x, y] = centre();
  // Only the width overflows here: the dialog grew to hold the taller page.
  const before = dialog.scrollLeft;
  await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
  for (let step = 1; step <= 5; step++) await mouse('mouseMoved', x - step * 12, y - step * 8, { button: 'left', buttons: 1 });
  await mouse('mouseReleased', x - 60, y - 40, { button: 'left', clickCount: 1 });
  await until('the drag panned the page', () => dialog.scrollLeft > before + 30);

  await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
  await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 });
  await cdp().send('Input.dispatchKeyEvent', { type: 'keyDown', key: '0', code: 'Digit0', modifiers: 2, windowsVirtualKeyCode: 48 });
  await until('Ctrl+0 inside the page reset it', () => scale() === 1);
  await cdp().send('Input.dispatchKeyEvent', { type: 'keyDown', key: '=', code: 'Equal', modifiers: 2, windowsVirtualKeyCode: 187 });
  await until('Ctrl+= inside the page zoomed', () => scale() > 1);

  dialog.querySelector<HTMLButtonElement>('.gg-md-page-close')!.click();
  expect(frame.style.transform).toBe('');
  expect(frame.style.marginBottom).toBe('');
  expect(host.querySelector('iframe')).toBe(frame);
});

it('pinches with two fingers', async () => {
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const { scale, centre } = await enlarged();
  const [x, y] = centre();
  await touch('touchStart', [[x - 30, y], [x + 30, y]]);
  for (let step = 1; step <= 6; step++) await touch('touchMove', [[x - 30 - step * 10, y], [x + 30 + step * 10, y]]);
  await touch('touchEnd', []);
  await until('the pinch zoomed', () => scale() > 1.5);
});

it('leaves a plain wheel to scroll a page longer than its dialog', async () => {
  const { dialog, scale, centre } = await enlarged('<div style="height:1600px">long report</div>');
  const [x, y] = centre();
  await wheel(x, y, 200);
  await until('the dialog scrolled', () => dialog.scrollTop > 0);
  expect(scale()).toBe(1);
  await wheel(x, y, -100, 2);
  await until('Ctrl+wheel still zooms', () => scale() > 1);
});
