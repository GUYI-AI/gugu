import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { Markdown } from '@/components/markdown/Markdown';
import '@renderer/lib/stores/app-state';
import { MentionPill } from '@/components/markdown/MentionPill';
import { buildBubbleStyle } from '@/components/chat/messageBubbleStyle';
import '@gugu/session-shared/markdown.css';
import '@/styles/tokens.css';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | undefined;
let root: Root | undefined;
const previousScale = document.documentElement.style.getPropertyValue('--text-scale');
const previousTheme = document.documentElement.getAttribute('data-theme');
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  document.documentElement.style.setProperty('--text-scale', previousScale);
  if (previousTheme === null) document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', previousTheme);
});

it.each([
  { width: 390, theme: 'dark' }, { width: 390, theme: 'light' },
  { width: 1280, theme: 'dark' }, { width: 1280, theme: 'light' },
])('keeps the complete file pill inside the bubble at $width in $theme', async ({ width, theme }) => {
  await page.viewport(width, 844);
  document.documentElement.setAttribute('data-theme', theme);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const long = `查看《${'电商AI落地与RPA自动化实施方案'.repeat(12)}》`;
  await act(async () => root!.render(
    <div className="gugu-skin" style={{ width: width === 390 ? 294 : 420, containerType: 'inline-size' }}>
      {[long, '方案'].map(label => <div key={label} data-bubble style={buildBubbleStyle(false, false, width === 390)}>
        <div className="gg-md"><p><MentionPill href="gugu-file://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" title={label}
          file={label} unavailable onClick={event => event.preventDefault()}>{label}</MentionPill></p></div>
      </div>)}
    </div>,
  ));
  const bubbles = [...host.querySelectorAll<HTMLElement>('[data-bubble]')];
  for (const bubble of bubbles) {
    const pill = bubble.querySelector<HTMLElement>('.gg-file-pill')!;
    const label = pill.querySelector<HTMLElement>('.gg-md-mention-label')!;
    const icon = pill.querySelector<HTMLElement>('.gg-md-mention-icon')!;
    const bounds = bubble.getBoundingClientRect();
    const style = getComputedStyle(bubble);
    const contentRight = bounds.right - parseFloat(style.paddingRight);
    const pillBounds = pill.getBoundingClientRect();
    expect(pillBounds.width).toBeGreaterThan(0);
    expect(pillBounds.right).toBeLessThanOrEqual(contentRight + 0.5);
    expect(pillBounds.left).toBeGreaterThanOrEqual(bounds.left + parseFloat(style.paddingLeft) - 0.5);
    expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(pillBounds.right);
    expect(icon.getBoundingClientRect().width).toBeGreaterThan(10);
    expect(getComputedStyle(label).textOverflow).toBe('ellipsis');
  }
  const longLabel = bubbles[0].querySelector<HTMLElement>('.gg-md-mention-label')!;
  expect(longLabel.scrollWidth).toBeGreaterThan(longLabel.clientWidth);
  const shortLabel = bubbles[1].querySelector<HTMLElement>('.gg-md-mention-label')!;
  expect(shortLabel.scrollWidth).toBe(shortLabel.clientWidth);
  expect(bubbles[1].getBoundingClientRect().width).toBeLessThan(120);
});

/** The place's left edge less the name's visible end (the characters that fit before the ellipsis, then the ellipsis). */
function gapBeforePlace(name: HTMLElement, place: HTMLElement): number {
  const text = name.firstChild as Text;
  const ellipsis = name.appendChild(document.createElement('span'));
  ellipsis.textContent = '\u2026';
  const ellipsisWidth = ellipsis.getBoundingClientRect().width;
  ellipsis.remove();
  const limit = name.getBoundingClientRect().right - ellipsisWidth;
  const range = document.createRange();
  let end = name.getBoundingClientRect().left;
  for (let i = 0; i < text.length; i += 1) {
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    if (range.getBoundingClientRect().right > limit + 0.5) break;
    end = range.getBoundingClientRect().right;
  }
  return place.getBoundingClientRect().left - (end + ellipsisWidth);
}

it.each(['dark', 'light'])('keeps a long cited name\'s place whole, right after its ellipsis, in %s', async (theme) => {
  await page.viewport(390, 844);
  document.documentElement.setAttribute('data-theme', theme);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const label = `${'电商AI落地与RPA自动化实施方案'.repeat(6)}.md (Lines 3–4)`;
  await act(async () => root!.render(
    <div className="gugu-skin" style={{ width: 294, containerType: 'inline-size' }}>
      <div data-bubble style={buildBubbleStyle(false, false, true)}>
        <div className="gg-md"><p><MentionPill href="gugu-file://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" title={label} file={label} mention
          onClick={event => event.preventDefault()}>{label}</MentionPill></p></div>
      </div>
    </div>,
  ));
  const pill = host.querySelector<HTMLElement>('.gg-file-pill')!;
  const name = pill.querySelector<HTMLElement>('.gg-md-mention-label')!;
  const place = pill.querySelector<HTMLElement>('.gg-md-mention-place');
  expect(place?.textContent).toBe(' (Lines 3–4)');
  expect(place!.scrollWidth).toBeLessThanOrEqual(place!.clientWidth);
  expect(place!.getBoundingClientRect().right).toBeLessThanOrEqual(pill.getBoundingClientRect().right);
  expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
  expect(gapBeforePlace(name, place!)).toBeLessThanOrEqual(parseFloat(getComputedStyle(name).fontSize));
});

it.each([
  ['预算 · 初稿.pdf', ''],
  ['预算 · 初稿.pdf', ' (Page 2)'],
  ['方案.pdf', ' · 第 4 页'],
  ['方案.pdf', ' · Line 8'],
  ['方案.pdf', ' · 附录.csv'],
])('draws the PDF icon for "%s" and keeps its citation "%s" separate', async (name, place) => {
  await page.viewport(375, 812);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const target = 'gugu-file://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await act(async () => root!.render(
    <Markdown trust="chat" content={`@[${name}${place}](${target})`} wholeNames />
  ));
  const pill = host.querySelector('.gg-file-pill')!;
  expect(pill.getAttribute('href')).toBe(target);
  expect(pill.textContent).toBe(name + place);
  expect.soft(pill.querySelector('[data-file-icon]')?.getAttribute('data-file-icon')).toBe('pdf');
  expect(pill.querySelector('.gg-md-mention-label')?.textContent).toBe(name);
  expect(pill.querySelector('.gg-md-mention-place')?.textContent ?? '').toBe(place);
});

it.each([1, 1.25])('keeps a trailing comma beside a sent reference at phone scale %s', async (scale) => {
  await page.viewport(375, 812);
  host = document.createElement('div');
  document.documentElement.style.setProperty('--text-scale', String(scale));
  document.body.appendChild(host);
  root = createRoot(host);
  const file = 'gugu-file://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const long = `@[${'年度项目实施方案'.repeat(6)}.md](${file})`;
  const samples = [`${long}，下一句`, long, `@[计划](${file})，下一句`, '[普通链接](https://example.org)，下一句'];
  await act(async () => root!.render(
    <div className="gugu-skin" style={{ width: 279, containerType: 'inline-size' }}>
      {samples.map(content => <div key={content} data-message-bubble style={buildBubbleStyle(false, false, true)}>
        <Markdown trust="chat" content={content} wholeNames />
      </div>)}
    </div>,
  ));
  const [line, plain, short, web] = host.querySelectorAll<HTMLElement>('.gg-md p');
  const pill = line.querySelector<HTMLElement>('.gg-file-pill')!;
  const bounds = pill.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(line);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  document.dispatchEvent(new ClipboardEvent('copy', { clipboardData }));
  selection.removeAllRanges();
  expect(clipboardData.getData('text/plain')).toBe(samples[0]);
  expect(pill.textContent).not.toContain('，');
  expect(web.textContent).toBe('普通链接，下一句');
  expect(short.querySelector('.gg-file-pill')!.getBoundingClientRect().width).toBeLessThan(100);
  expect(plain.querySelector('.gg-file-pill')!.getBoundingClientRect().width).toBeCloseTo(plain.getBoundingClientRect().width, 0);
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && !walker.currentNode.textContent?.startsWith('，')) { /* find the comma outside the link */ }
  range.setStart(walker.currentNode, 0);
  range.setEnd(walker.currentNode, 1);
  const comma = range.getBoundingClientRect();
  expect(comma.top).toBeLessThan(bounds.bottom);
  expect(comma.bottom).toBeGreaterThan(bounds.top);
  expect(comma.right).toBeLessThanOrEqual(line.getBoundingClientRect().right + 0.5);
});
