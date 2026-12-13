import { EditorView, runScopeHandlers } from '@codemirror/view';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { CodeMirrorDiffEditor } from '@renderer/lib/codemirror/diff-editor';
import { loadLanguage } from '@renderer/lib/codemirror/languages';
import { ThemeContext } from '@renderer/lib/providers/theme-context';
import { TextModel } from '@renderer/lib/text-model/text-model';
import type { DiffViewState } from '@renderer/lib/editor/diff-view-state';
import { isMacHost } from '@shared/host-os';
import '@/styles/tokens.css';
import '@renderer/index.css';

const models = vi.hoisted(() => new Map<string, TextModel>());
const snapshots = vi.hoisted(() => new Map<string, DiffViewState>());
vi.mock('@renderer/lib/text-model/model-registry', () => ({ modelRegistry: {
  modelStatus: { get: () => 'ready' },
  getModelByUri: (uri: string) => models.get(uri),
  restoreDiffViewState: (_: string, uri: string) => snapshots.get(uri),
  saveDiffViewState: (_: string, uri: string, state: DiffViewState) => snapshots.set(uri, state),
} }));
vi.mock('@renderer/lib/text-model/model-status-overlay', () => ({ ModelStatusOverlay: () => null }));
vi.mock('@renderer/lib/codemirror/languages', () => ({ loadLanguage: vi.fn(async () => []) }));

const original = 'git://diff/base.txt';
const modified = 'file:///diff/work.txt';
const other = 'file:///diff/other.txt';
const previousTheme = document.documentElement.dataset.theme;
let cleanup: () => void;
afterEach(() => {
  cleanup();
  models.clear();
  snapshots.clear();
  if (previousTheme) document.documentElement.dataset.theme = previousTheme;
  else delete document.documentElement.dataset.theme;
});

function mount() {
  models.set(original, new TextModel(original, 'plaintext', 'Start\nOriginal text\nEnd'));
  models.set(modified, new TextModel(modified, 'plaintext', 'Start\nUpdated text\nEnd'));
  models.set(other, new TextModel(other, 'plaintext', 'Another file'));
  const parent = document.body.appendChild(document.createElement('div'));
  const root = createRoot(parent);
  cleanup = () => { root.unmount(); parent.remove(); };
  const views = () => [...parent.querySelectorAll<HTMLElement>('.cm-editor')].map(node => EditorView.findFromDOM(node)!);
  const show = (theme: 'emlight' | 'emdark', diffStyle: 'split' | 'unified', modifiedUri = modified) => {
    document.documentElement.dataset.theme = theme === 'emlight' ? 'light' : 'dark';
    parent.className = 'gugu-skin ' + theme;
    parent.style.height = '320px';
    flushSync(() => root.render(
      <ThemeContext.Provider value={{ theme, effectiveTheme: theme, preference: 'system', toggleTheme: vi.fn(), setTheme: vi.fn(), setPreference: vi.fn() }}>
        <CodeMirrorDiffEditor originalUri={original} modifiedUri={modifiedUri} diffStyle={diffStyle} />
      </ThemeContext.Provider>,
    ));
  };
  return { show, views };
}

it.each(['split', 'unified'] as const)('%s: switching themes keeps the focused editor and its selection and undo', async style => {
  const { show, views } = mount();
  show('emlight', style);
  await expect.poll(() => views().length).toBe(style === 'split' ? 2 : 1);
  const right = views().at(-1)!;
  right.focus();
  right.dispatch({ changes: { from: 5, insert: '!' }, selection: { anchor: 6, head: 14 }, userEvent: 'input.type' });
  expect(document.activeElement).toBe(right.contentDOM);
  const light = getComputedStyle(right.dom).backgroundColor;
  show('emdark', style);
  await expect.poll(() => views().at(-1)?.state.facet(EditorView.darkTheme)).toBe(true);
  const current = views().at(-1)!;
  expect(getComputedStyle(current.dom).backgroundColor).not.toBe(light);
  expect(document.activeElement === current.contentDOM, 'modified side still focused').toBe(true);
  expect(current.contentDOM).toBe(right.contentDOM);
  expect(current.state.selection.main).toMatchObject({ anchor: 6, head: 14 });
  if (style === 'split') {
    expect(views()[0]!.state.readOnly).toBe(true);
    expect(views()[0]!.state.facet(EditorView.darkTheme)).toBe(true);
  }
  runScopeHandlers(current, new KeyboardEvent('keydown', { key: 'z', [isMacHost() ? 'metaKey' : 'ctrlKey']: true }), 'editor');
  expect(current.state.doc.toString()).toBe('Start\nUpdated text\nEnd');
});

it('uses the latest theme when the language arrives, rebuilding only for a different layout or file', async () => {
  const language = Promise.withResolvers<[]>();
  const load = vi.mocked(loadLanguage).mockClear().mockReturnValueOnce(language.promise);
  const { show, views } = mount();
  show('emlight', 'split');
  show('emdark', 'split');
  language.resolve([]);
  await expect.poll(() => views().length).toBe(2);
  expect(views().every(view => view.state.facet(EditorView.darkTheme))).toBe(true);
  expect(load).toHaveBeenCalledTimes(1);
  const split = views()[1]!;
  show('emdark', 'unified');
  await expect.poll(() => views().length).toBe(1);
  const unified = views()[0]!;
  expect(unified).not.toBe(split);
  show('emdark', 'unified', other);
  await expect.poll(() => views()[0]?.state.doc.toString()).toBe('Another file');
  expect(views()[0]).not.toBe(unified);
});
