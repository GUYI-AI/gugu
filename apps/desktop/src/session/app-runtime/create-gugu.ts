import { BRIDGE_VERBS } from '@shared/extensions/bridge-protocol';
import { coded, guguError, type GuguHost } from './host';
import { selectionMenuApi } from './selection-menu';
import { filesApi } from './create-gugu-files';
import { cloudPart, dispatchPart, navigationPart, readersPart, viewsPart } from './create-gugu-parts';

/**
 * `gugu` itself, built on a host — the same object wherever an App runs (F16): a page (desktop webview or
 * phone iframe, `gugu-entry.ts`) and an App's MCP program (`program-entry.ts`). What a host does not offer
 * is not there: a program has no editor and no clipboard, and its host refuses what needs a person's gesture.
 */

type FilesModule = typeof import('./files-entry');
type CodemirrorModule = typeof import('./codemirror-entry');
type MarkdownModule = typeof import('./markdown-entry');

export function createGugu(
  raw: GuguHost & Record<string, unknown>,
  load: { files(): Promise<FilesModule>; codemirror?(): Promise<CodemirrorModule>; markdown?(): Promise<MarkdownModule> },
): Readonly<Record<string, unknown>> {
  // Every request verb, top-level or in a group (`appFiles`, `pages`, `surfaces`, `projection` …), rejects with a coded
  // Error (see `coded`); subscriptions (`on…`) and `apiVersion` pass through as they are.
  const verbs = new Set(Object.keys(BRIDGE_VERBS));
  const host = { ...raw, reportError: coded(raw.reportError) } as GuguHost & Record<string, unknown>;
  for (const [key, group] of Object.entries(raw)) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
    host[key] = Object.fromEntries(Object.entries(group).map(([member, fn]) =>
      [member, typeof fn === 'function' ? coded(fn as (...args: never[]) => unknown) : fn]));
  }
  /** Loaded with the first files verb: `bind.text` takes a file already open, so the module is here by then. */
  let filesModule: FilesModule | null = null;
  const loadFiles = () =>
    load.files().then((m) => {
      filesModule = m;
      return m;
    });
  let editor: CodemirrorModule | null = null;
  let editorLoading: Promise<CodemirrorModule['codemirror']> | null = null;

  const selectionMenu = selectionMenuApi(host);
  // `gugu.files` is built in create-gugu-files.ts; the other areas' members in create-gugu-parts.ts, assigned below in turn.
  const files = filesApi(host, raw, loadFiles, selectionMenu);

  // Every v1 member; `appFiles`, `chats`, `checkPage`, `clipboard`, `messages`, `theme` and `onFilesChanged` (it is
  // `files.onChanged`) are host halves.
  const api: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (['navigationGo', 'navigationClaimBack', 'onBack', 'appFiles', 'chats', 'checkPage', 'clipboard', 'bindings', 'messages', 'prompts', 'credentials', 'cloud', 'framed', 'program', 'session', 'background', 'sessions', 'theme', 'onFilesChanged', 'onDownloadProgress', 'onCloudHeard', 'onSchedulesChanged', 'modal', 'onModalFocus', 'projection', 'onProjection', 'onProjectionSource', 'pages', 'onTaskPage', 'surfaces', 'onSurface', 'projectionMedia'].includes(key)) continue;
    api[key] = typeof value === 'function' && verbs.has(key) ? coded(value as (...args: never[]) => unknown) : value;
  }
  api.files = files;
  // The file menu (showContextMenu) and the selection menu (showSelection) are two things: while one is open the other is not drawn.
  if (typeof api.showContextMenu === 'function') {
    const showContextMenu = api.showContextMenu as (menu: unknown) => Promise<unknown>;
    api.showContextMenu = async (menu: unknown) => {
      const release = selectionMenu.hold();
      try { return await showContextMenu(menu); } finally { release(); }
    };
  }
  Object.assign(api, navigationPart(raw));
  Object.assign(api, viewsPart(host, raw));
  Object.assign(api, dispatchPart(raw));
  /**
   * Collaborative text in a JSON file (摩擦单 F8): `{ $text: initial }`, the form the file service builds a Y.Text from
   * (an agent writes the same in its data). Read back it is a plain string; `f.textAt(path)` edits it letter by letter.
   */
  api.text = (initial: unknown = '') => {
    if (typeof initial !== 'string') throw guguError('invalid', 'gugu.text takes the text to start with, a string');
    return Object.freeze({ $text: initial });
  };
  if (load.codemirror) {
    const loadCodemirror = load.codemirror;
    api.bind = Object.freeze({
      codemirror(view: unknown, file: unknown) {
        if (!editor) throw guguError('invalid', 'Load the editor with await gugu.codemirror() and build the view from it first');
        // A picture pasted or dropped in goes in through this page's own upload (its grants, its gesture rules).
        return editor.bindCodemirror(view, file, { upload: files.upload, reportError: host.reportError });
      },
      /** A text file on a `<textarea>` / `<input>`, or on a view the App draws (摩擦单 F59): `text-binding.ts`. */
      text(view: unknown, file: unknown) {
        if (!filesModule) throw guguError('invalid', 'bind.text takes a text file from await gugu.files.open(…)');
        return filesModule.bindText(view, file);
      },
    });
    api.codemirror = () =>
      (editorLoading ??= loadCodemirror().then((m) => {
        editor = m;
        return m.codemirror;
      }));
  }
  Object.assign(api, readersPart(raw));
  Object.assign(api, cloudPart(raw, host));
  // The host's markdown rendering for a page (markdown-entry.ts): links in it go through this very `gugu`.
  if (load.markdown) {
    const loadMarkdown = load.markdown;
    let markdown: ReturnType<MarkdownModule['markdownFor']> | null = null;
    api.markdown = () => (markdown ??= loadMarkdown().then((m) => m.markdownFor(api as never)));
  }
  return Object.freeze(api);
}
