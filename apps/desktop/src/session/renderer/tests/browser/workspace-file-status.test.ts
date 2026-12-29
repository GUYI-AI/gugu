import { destroyCodeMirror } from '../../../../../../../tests/support/destroyCodeMirror';
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import tokensCss from '@/styles/tokens.css?raw';
import uiCss from '@/session/app-runtime/ui/ui.css?raw';
import { appPaletteCss } from '@/session/app-runtime/ui/app-palette.mjs';
import { codemirror } from '@/session/app-runtime/codemirror-entry';
import appUrl from '../../../../../preinstalled-apps/workspace/app.js?url';
import html from '../../../../../preinstalled-apps/workspace/index.html?raw';
import css from '../../../../../preinstalled-apps/workspace/style.css?raw';
import { until } from '../../../../../../../tests/support/awaitCondition';

let frame: HTMLIFrameElement;
afterEach(() => {
  const doc = frame?.contentDocument;
  if (doc) destroyCodeMirror(doc);
  frame?.remove();
});

async function workspaceFrame(width: number) {
  await page.viewport(960, 700);
  frame = document.createElement('iframe');
  frame.style.cssText = `width:${width}px;height:620px;border:0`;
  document.body.append(frame);
  const doc = frame.contentDocument!, guest = frame.contentWindow!;
  doc.open(); doc.write(html.replace(/<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g, '')); doc.close();
  const style = doc.createElement('style');
  style.textContent = appPaletteCss(tokensCss) + uiCss + css;
  doc.head.append(style);

  function start() {
    const app = doc.createElement('script');
    app.type = 'module';
    app.src = appUrl;
    doc.head.append(app);
  }
  return { doc, guest, start };
}

it.each(['en', 'zh-CN'])('fits pending JSON edits in the phone chat preview header (%s)', async locale => {
  const { doc, guest, start } = await workspaceFrame(348);
  const entry = { id: 'config', chat: 'group', name: 'config.json', type: 'json', size: 12 };
  const data = { count: 1 };
  const noop = () => {};
  Object.assign(guest, { gugu: {
    getContext: async () => ({
      locale, chat: { id: entry.chat, kind: 'group' }, file: entry,
      viewState: { phoneChatFilePreview: true }, capabilities: ['files:read', 'files:write'],
    }),
    onContextChanged: noop, onLink: noop, setTabTitle: async () => {}, codemirror: async () => codemirror,
    files: {
      viewPreferences: async () => ({ showAppData: false }), onChanged: () => noop, forward: noop,
      open: async () => ({
        entry, type: 'json', readOnly: false, status: 'online', data, toJSON: () => ({ ...data }),
        transact: (write: () => void) => write(), onChange: () => noop, onStatus: () => noop,
        close: noop, presence: { others: [], onChange: () => noop },
      }),
    },
  } });
  start();
  await until('the phone JSON editor is ready', () => !!doc.querySelector('.phone-chat-text-preview .cm-editor'));
  const view = codemirror.EditorView.findFromDOM(doc.querySelector<HTMLElement>('.cm-editor')!)!;
  const apply = doc.getElementById('json-apply')!;
  const discard = doc.getElementById('json-discard')!;
  const edit = (count: number) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: JSON.stringify({ count }) } });
  const visibleActions = () => [...doc.querySelectorAll<HTMLButtonElement>('.doc-actions button')]
    .filter(button => button.offsetWidth > 0).map(button => button.id);
  const savedActions = ['phone-text-share', 'phone-text-download', 'more'];
  expect(visibleActions()).toEqual(savedActions);
  edit(2);
  expect(visibleActions()).toEqual(['json-discard', 'json-apply', 'more']);
  const meta = doc.getElementById('phone-text-meta')!.getBoundingClientRect();
  expect(meta.width).toBeGreaterThan(0);
  expect(meta.bottom).toBeLessThanOrEqual(doc.querySelector('.doc-head')!.getBoundingClientRect().bottom);
  expect(doc.getElementById('doc-title')!.offsetWidth).toBeGreaterThan(0);
  for (const button of [apply, discard, doc.getElementById('more')!]) {
    const box = button.getBoundingClientRect();
    expect(box.width).toBeGreaterThan(0);
    expect(doc.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)).toBe(button);
  }
  apply.click();
  expect(data.count).toBe(2);
  expect(visibleActions()).toEqual(savedActions);
  edit(3);
  discard.click();
  expect(JSON.parse(view.state.doc.toString())).toEqual({ count: 2 });
  expect(visibleActions()).toEqual(savedActions);
});

it('resets the previous file badge when a pane reuses its editor, and still shows current Markdown status', async () => {
  const { doc, guest, start } = await workspaceFrame(515);
  const workspace = { id: 'fixture', root: '/synthetic/session', thisMachine: true };
  const outside = { id: '/synthetic/outside.md', name: 'outside.md', absolutePath: '/synthetic/outside.md', workspace: workspace.id, type: 'text', readOnly: true };
  const source = { id: 'src/fixture.ts', name: 'fixture.ts', absolutePath: '/synthetic/session/src/fixture.ts', workspace: workspace.id, type: 'text' };
  const text = 'export const healthy = true;';
  const context = (file: typeof outside | typeof source) => ({ locale: 'en', workspace, file, tabId: file.id, capabilities: ['files:read', 'files:write'] });
  let changeContext: (next: ReturnType<typeof context>) => void;
  const statusListeners = new Set<(status: string) => void>();
  const noop = () => {};
  Object.assign(guest, { gugu: {
    getContext: async () => context(outside),
    onContextChanged: (listener: typeof changeContext) => { changeContext = listener; },
    onLink: noop,
    setTabTitle: async () => {},
    codemirror: async () => codemirror,
    markdown: async () => ({ render: (target: HTMLElement, content: string) => { target.textContent = content; } }),
    files: {
      list: async () => [source],
      draft: async () => null,
      draftWithBase: async () => null,
      onChanged: () => noop,
      readText: async () => ({ entry: source, content: text, exact: true }),
      open: async () => ({
        entry: outside, type: 'text', text: '# External read-only Markdown', readOnly: true, status: 'online',
        onChange: () => noop,
        onStatus: (show: (status: string) => void) => { statusListeners.add(show); return () => statusListeners.delete(show); },
        close: noop, presence: { others: [], onChange: () => noop },
        bind: (editor: InstanceType<typeof codemirror.EditorView>) => {
          editor.dispatch({
            changes: { from: 0, insert: '# External read-only Markdown' },
            effects: codemirror.state.StateEffect.appendConfig.of([
              codemirror.EditorState.readOnly.of(true), codemirror.EditorView.editable.of(false),
            ]),
          });
          return noop;
        },
      }),
    },
  } });
  start();

  const badge = doc.querySelector<HTMLElement>('#doc-status')!;
  const title = doc.querySelector<HTMLElement>('#doc-title')!;
  const outsideIsReady = () => title.textContent === outside.name && badge.textContent === 'Read-only'
    && !!doc.querySelector('#editor .cm-content[contenteditable="false"]');
  await until('the outside Markdown is open and shows Read-only', outsideIsReady);
  expect(badge.dataset.status).toBe('online');

  // The real pane reuses its Workspace guest; only its host-supplied file changes.
  changeContext!(context(source));
  const editor = () => doc.querySelector<HTMLElement>('#editor .cm-content[contenteditable="true"]');
  await until('the writable TypeScript source is displayed in the editor', () => title.textContent === source.name && editor()?.textContent === text);
  expect(badge.textContent).toBe('');
  expect(badge.dataset.status).toBeUndefined();

  changeContext!(context(outside));
  await until('the reopened Markdown shows its own Read-only status', outsideIsReady);
  for (const listener of statusListeners) listener('offline');
  expect(badge.textContent).toBe('Offline: changes catch up when back online');
  expect(badge.dataset.status).toBe('offline');
  for (const listener of statusListeners) listener('online');
  expect(badge.textContent).toBe('Read-only');
});

it('words the find box of a chat text file in the reader language', async () => {
  const { doc, guest, start } = await workspaceFrame(515);
  const entry = { id: 'notes', chat: 'group', name: 'notes.txt', type: 'text', size: 3 };
  const noop = () => {};
  Object.assign(guest, { gugu: {
    getContext: async () => ({ locale: 'zh-CN', chat: { id: entry.chat, kind: 'group' }, file: entry, capabilities: ['files:read', 'files:write'] }),
    onContextChanged: noop, onLink: noop, setTabTitle: async () => {}, codemirror: async () => codemirror,
    files: {
      onChanged: () => noop, forward: noop,
      open: async () => ({
        entry, type: 'text', text: 'one', readOnly: false, status: 'online',
        onChange: () => noop, onStatus: () => noop, close: noop, presence: { others: [], onChange: () => noop },
        bind: () => noop,
      }),
    },
  } });
  start();

  await until('the text file is in the editor', () => !!doc.querySelector('#editor .cm-content'));
  doc.querySelector('#editor .cm-content')!.dispatchEvent(new (guest as Window & typeof globalThis).KeyboardEvent('keydown', {
    key: 'f', code: 'KeyF', keyCode: 70, ctrlKey: !navigator.platform.startsWith('Mac'), metaKey: navigator.platform.startsWith('Mac'), bubbles: true, cancelable: true,
  }));
  await until('the find box is open', () => !!doc.querySelector('.cm-search'));
  const panel = doc.querySelector('.cm-search')!;
  const words = [panel.textContent, ...[...panel.querySelectorAll('[placeholder], [aria-label]')]
    .flatMap(element => [element.getAttribute('placeholder'), element.getAttribute('aria-label')])].join(' ');
  expect(words).toContain('区分大小写');
  expect(words).not.toMatch(/[A-Za-z]/);
});
