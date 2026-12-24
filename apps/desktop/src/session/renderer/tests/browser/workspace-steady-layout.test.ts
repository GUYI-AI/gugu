import { afterAll, beforeAll, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import html from '../../../../../preinstalled-apps/workspace/index.html?raw';
import workspaceCss from '../../../../../preinstalled-apps/workspace/style.css?raw';
import tokensCss from '@/styles/tokens.css?raw';
import uiCss from '@/session/app-runtime/ui/ui.css?raw';
import { appPaletteCss } from '@/session/app-runtime/ui/app-palette.mjs';
import { until } from '../../../../../../../tests/support/awaitCondition';

// The shipped Files App with the phone's touch rules on: nothing on the page moves as its state changes.
const base = { chat: 'group', type: 'binary', contentType: 'text/csv', size: 105, parentId: null, path: '', systemRole: null, readOnly: false, createdAt: null, updatedAt: null, createdBy: null, sourceMessageIds: [], keep: null, availability: 'available' };
const entries = [
  { ...base, id: 'one', name: 'orders.csv', displayName: 'orders.csv' },
  { ...base, id: 'two', name: 'members.csv', displayName: 'members.csv' },
  ...Array.from({ length: 8 }, (_, i) => ({ ...base, id: `more-${i}`, name: `orders-${i}.csv`, displayName: `orders-${i}.csv` })),
];
const style = document.createElement('style');
// The host's Back (the phone's back key), as the App holds it.
let back: (() => void) | null = null;
const phone = (css: string) => css.replaceAll('(hover: none) and (pointer: coarse)', '(min-width: 0px)');

beforeAll(async () => {
  localStorage.clear();
  await page.viewport(390, 700);
  style.textContent = appPaletteCss(tokensCss) + uiCss + phone(workspaceCss);
  document.head.append(style);
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  Object.assign(window, { gugu: {
    getContext: async () => ({ locale: 'zh-CN', themeMode: 'light', chat: { id: 'group', name: 'group', kind: 'group', groupId: 'group' }, capabilities: ['files:read', 'files:write'] }),
    onContextChanged: () => () => {}, onLink: () => () => {}, setTabTitle: async () => {},
    linkTo: async ({ file }: { file: { id: string } }) => `gugu-file://${file.id}`,
    navigation: { onBack: async (step: () => void) => { back = step; return async () => { back = null; }; } },
    showContextMenu: async ({ items }: { items: { id: string; label: string }[] }) => items.find((item) => item.label === '详情')?.id,
    files: { viewPreferences: async () => ({ showAppData: false }), list: async () => entries, onChanged: () => () => {}, openWith: async () => {}, canDelete: async (list: unknown[]) => list.map(() => true) },
  } });
  // Selection mode stays on with nothing picked only where the pointer is a finger.
  const media = window.matchMedia.bind(window);
  window.matchMedia = query => media(query.includes('pointer: coarse') ? '(min-width: 0px)' : query);
  await import('@/session/app-runtime/ui/ui-entry');
  // @ts-expect-error The preinstalled App is an unbundled ES module.
  await import('../../../../../preinstalled-apps/workspace/app.js');
  await until('the real Files App draws the files', () => document.querySelectorAll('li.file[data-id]').length === entries.length);
});
afterAll(() => { style.remove(); });

const row = (id: string) => document.querySelector<HTMLElement>(`li.file[data-id="${id}"]`)!;

it('picking the first file leaves the list where it was', async () => {
  await page.elementLocator(document.getElementById('select-files')!).click();
  // A pane the rows only just fit: the bar that a pick brings must not squeeze them.
  const list = document.getElementById('file-list')!;
  await page.viewport(390, Math.ceil(list.getBoundingClientRect().top + list.scrollHeight) + 10);
  const places = () => [...list.querySelectorAll('li.file')].map((li) => {
    const box = li.getBoundingClientRect();
    return [Math.round(box.left), Math.round(box.top), Math.round(box.height)];
  });
  const before = places();
  await page.elementLocator(row('one').querySelector('.file-open')!).click();
  await until('one file is picked', () => document.querySelector('aside.files')!.classList.contains('has-picks'));
  expect(places()).toEqual(before);
  await page.elementLocator(document.getElementById('select-files')!).click();
  await until('selection is over', () => !document.querySelector('aside.files')!.classList.contains('has-picks'));
  await page.viewport(390, 700);
});

it('a phone group\'s Select, alone on its bar, ends 16 from the screen edge', async () => {
  document.body.classList.add('phone-group-folder-menu');
  const button = document.getElementById('select-files')!;
  const fromEdge = () => {
    const range = document.createRange();
    range.selectNodeContents(button);
    return Math.round(window.innerWidth - range.getBoundingClientRect().right);
  };
  expect(fromEdge()).toBe(16);
  expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  await page.elementLocator(button).click();
  expect(fromEdge()).toBe(16);
  await page.elementLocator(button).click();
  document.body.classList.remove('phone-group-folder-menu');
});

it('the row being renamed keeps its file mark', async () => {
  row('two').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
  await until('the name is a field', () => !!row('two').querySelector('.rename-input'));
  expect(row('two').querySelector('.file-mark')).not.toBeNull();
});

it('the back key closes a file\'s details and nothing else', async () => {
  expect(back).toBeNull();
  row('one').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  const details = document.getElementById('details')!;
  await until('the details are open', () => !details.hidden && !!back);
  back!();
  expect(details.hidden).toBe(true);
  await until('the key is the host\'s again', () => !back);
});

it.each([900, 600])('reading and editing a document start their words on one line at %spx', async (width) => {
  const frame = document.createElement('iframe');
  frame.style.cssText = `width:${width}px;height:400px;border:0`;
  await page.viewport(1000, 700);
  document.body.append(frame);
  const doc = frame.contentDocument!;
  doc.open(); doc.write(html.replace(/<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g, '')); doc.close();
  const sheet = doc.createElement('style');
  // The line inset is CodeMirror's own base theme.
  sheet.textContent = `:root { --em-font-body:14px; --em-lh-body:20px; --em-spacing-xs:4px; --em-spacing-sm:8px; --em-spacing-md:12px; --em-spacing-lg:16px; }\n${uiCss}\n${workspaceCss}\n.cm-scroller { display:flex } .cm-content { flex-grow:2; min-width:0 } .cm-line { padding: 0 2px 0 6px }`;
  doc.head.append(sheet);
  doc.body.className = 'show-doc host-opened'; doc.body.dataset.state = 'doc';
  doc.getElementById('preview-doc')!.innerHTML = '<div class="gg-md"><p>words</p></div>';
  doc.getElementById('editor')!.innerHTML = '<div class="cm-editor"><div class="cm-scroller"><div class="cm-content"><div class="cm-line">words</div></div></div></div>';
  await until('the guest has its real width', () => doc.documentElement.clientWidth === width);
  const left = (selector: string) => {
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector(selector)!);
    return Math.round(range.getBoundingClientRect().left);
  };
  doc.body.dataset.mode = 'preview';
  const read = left('#preview-doc p');
  doc.body.dataset.mode = 'edit';
  expect(left('#editor .cm-line')).toBe(read);
  frame.remove();
});
