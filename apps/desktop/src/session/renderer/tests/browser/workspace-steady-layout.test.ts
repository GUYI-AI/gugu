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
];
const style = document.createElement('style');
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
    files: { viewPreferences: async () => ({ showAppData: false }), list: async () => entries, onChanged: () => () => {}, openWith: async () => {}, canDelete: async (list: unknown[]) => list.map(() => true) },
  } });
  // Selection mode stays on with nothing picked only where the pointer is a finger.
  const media = window.matchMedia.bind(window);
  window.matchMedia = query => media(query.includes('pointer: coarse') ? '(min-width: 0px)' : query);
  await import('@/session/app-runtime/ui/ui-entry');
  // @ts-expect-error The preinstalled App is an unbundled ES module.
  await import('../../../../../preinstalled-apps/workspace/app.js');
  await until('the real Files App draws both files', () => document.querySelectorAll('li.file[data-id]').length === 2);
});
afterAll(() => { style.remove(); });

const row = (id: string) => document.querySelector<HTMLElement>(`li.file[data-id="${id}"]`)!;
const place = (id: string) => { const box = row(id).getBoundingClientRect(); return [Math.round(box.left), Math.round(box.top)]; };

it('picking the first file leaves the list where it was', async () => {
  await page.elementLocator(document.getElementById('select-files')!).click();
  const before = [place('one'), place('two')];
  await page.elementLocator(row('one').querySelector('.file-open')!).click();
  await until('one file is picked', () => document.querySelector('aside.files')!.classList.contains('has-picks'));
  expect([place('one'), place('two')]).toEqual(before);
  await page.elementLocator(document.getElementById('select-files')!).click();
  await until('selection is over', () => !document.querySelector('aside.files')!.classList.contains('has-picks'));
});

it('the row being renamed keeps its file mark', async () => {
  row('two').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
  await until('the name is a field', () => !!row('two').querySelector('.rename-input'));
  expect(row('two').querySelector('.file-mark')).not.toBeNull();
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
