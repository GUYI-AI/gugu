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

it('resets the previous file badge when a pane reuses its editor, and still shows current Markdown status', async () => {
  await page.viewport(960, 700);
  frame = document.createElement('iframe');
  frame.style.cssText = 'width:515px;height:620px;border:0';
  document.body.append(frame);
  const doc = frame.contentDocument!, guest = frame.contentWindow!;
  doc.open(); doc.write(html.replace(/<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g, '')); doc.close();
  const style = doc.createElement('style');
  style.textContent = appPaletteCss(tokensCss) + uiCss + css;
  doc.head.append(style);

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
  const app = doc.createElement('script');
  app.type = 'module';
  app.src = appUrl;
  doc.head.append(app);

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
