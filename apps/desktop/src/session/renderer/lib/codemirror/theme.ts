import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { search } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

export const codeHighlighting = syntaxHighlighting(HighlightStyle.define([
  // Token roles in the vs / vs-dark palette the file editor has always used.
  { tag: [tags.keyword, tags.bool, tags.null], color: 'var(--syntax-keyword)' },
  { tag: [tags.string, tags.regexp], color: 'var(--syntax-string)' },
  { tag: [tags.number, tags.comment], color: 'var(--syntax-number)' },
  { tag: [tags.typeName, tags.className], color: 'var(--syntax-type)' },
]));

const unfoldMark = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m7 15 5 5 5-5M7 9l5-5 5 5'/%3E%3C/svg%3E") center / 14px no-repeat`;

/** The find box and its matches. Every editor that has a find box wears these: the code views and the Files app's. */
const findBoxStyles = {
  '.cm-panels': { backgroundColor: 'transparent', color: 'var(--code-fg)' },
  // Find floats over the text, so the split sides stay aligned while searching.
  '.cm-panels-top': { height: 0, overflow: 'visible', borderBottom: 'none' },
  '.cm-panel.cm-search': {
    position: 'absolute', top: '6px', right: '16px', maxWidth: 'calc(100% - 32px)', padding: '7px 36px 3px 7px',
    backgroundColor: 'var(--code-bg)', border: '1px solid var(--border)', borderRadius: '8px', boxShadow: 'var(--shadow-popover)',
    fontFamily: 'var(--em-font-sans)', fontSize: '12px',
  },
  '.cm-panel.cm-search label': {
    display: 'inline-flex', alignItems: 'center', gap: '6px', height: '24px', margin: '0 8px 4px 0', verticalAlign: 'top',
    fontSize: '12px', color: 'var(--foreground-muted)', cursor: 'pointer',
  },
  '.cm-panel.cm-search input[type=checkbox]': { width: '16px', height: '16px', margin: 0 },
  '.cm-panel.cm-search .cm-textfield': { width: '140px', height: '24px', minHeight: 0, fontFamily: 'inherit', margin: '0 4px 4px 0', padding: '0 8px', verticalAlign: 'top' },
  '.cm-panel.cm-search .cm-button': { display: 'inline-flex', alignItems: 'center', boxSizing: 'border-box', height: '24px', minHeight: 0, fontFamily: 'inherit', lineHeight: 'normal', fontWeight: 400, margin: '0 4px 4px 0', padding: '0 8px', verticalAlign: 'top' },
  '.cm-panel.cm-search [name=close]': {
    top: '9px', right: '7px', width: '20px', height: '20px', borderRadius: '4px', fontSize: '16px', lineHeight: '20px', color: 'var(--foreground-muted)', cursor: 'pointer',
  },
  '.cm-panel.cm-search [name=close]:hover': { backgroundColor: 'color-mix(in srgb, var(--foreground) 8%, transparent)', color: 'var(--foreground)' },
  '.cm-textfield': { backgroundColor: 'var(--code-bg)', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: '6px', fontSize: '12px' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'transparent', color: 'var(--foreground)', border: 'none', borderRadius: '6px', fontSize: '12px', cursor: 'pointer' },
  '.cm-button:hover': { backgroundColor: 'color-mix(in srgb, var(--foreground) 8%, transparent)' },
  '.cm-button:active': { backgroundImage: 'none', backgroundColor: 'color-mix(in srgb, var(--foreground) 12%, transparent)' },
  // The library's own are yellow and orange by day, cyan and magenta by night.
  // These are solid, so that a match reads the same on a changed word's green or red; the current one has a ring.
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--warn) 56%, var(--code-bg))' },
  '.cm-searchMatch-selected': { boxShadow: '0 0 0 2px var(--warn)' },
};

/** The same find box for an editor that brings its own look (the Files app's writing editors). */
export const findBox = [search({ top: true }), EditorView.theme(findBoxStyles)];

export function codeTheme(dark: boolean) {
  return [EditorView.theme({
    '&': { color: 'var(--foreground)', backgroundColor: 'var(--code-bg)', fontSize: '13px' },
    '.cm-scroller': { fontFamily: 'var(--em-font-mono)', lineHeight: '20px' },
    '.cm-content': { padding: '8px 0' },
    '.cm-line': { padding: '0 4px' },
    '.cm-gutters': { backgroundColor: 'var(--code-gutter)', color: 'var(--code-line-number)', border: 'none' },
    '.cm-lineNumbers .cm-gutterElement': { minWidth: '2ch' },
    '.cm-cursor': { borderLeftColor: 'var(--code-fg)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--code-selection-bg)' },
    '.cm-activeLine': { backgroundColor: 'var(--code-line-highlight)' },
    '.cm-merge-a .cm-changedLine, &.cm-merge-a .cm-changedLine, .cm-deletedChunk': { backgroundColor: 'var(--code-removed-line-bg)' },
    '.cm-merge-b .cm-changedLine, &.cm-merge-b .cm-changedLine, .cm-inlineChangedLine': { backgroundColor: 'var(--code-inserted-line-bg)' },
    '&.cm-merge-a .cm-changedText, .cm-deletedText': { background: 'var(--code-removed-text-bg)' },
    '&.cm-merge-b .cm-changedText': { background: 'var(--code-inserted-text-bg)' },
    '&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter': { backgroundColor: 'var(--foreground-diff-deleted)' },
    '&.cm-merge-b .cm-changedLineGutter': { backgroundColor: 'var(--foreground-diff-added)' },
    '.cm-inlineChangedLineGutter': { backgroundColor: 'var(--foreground-diff-modified)' },
    // A removed line starts where `.cm-line` does.
    '.cm-deletedChunk': { userSelect: 'text', padding: '0 4px' },
    // A file that is wholly new or wholly gone: the line colour says it, there is no smaller difference to mark.
    '&.cm-one-sided .cm-changedText, &.cm-one-sided .cm-deletedText': { background: 'none' },
    '.cm-collapsedLines': {
      // The space around it is a clear border: the editor measures a widget without its margins, and the line numbers would drift.
      display: 'flex', alignItems: 'center', gap: '6px', boxSizing: 'border-box', height: '28px', padding: '0 4px',
      border: 'solid transparent', borderWidth: '2px 0', background: 'color-mix(in srgb, var(--foreground) 4%, transparent) padding-box', color: 'var(--foreground-muted)',
      fontFamily: 'var(--em-font-sans)', fontSize: '12px',
    },
    '.cm-collapsedLines:hover': { background: 'color-mix(in srgb, var(--foreground) 8%, transparent) padding-box', color: 'var(--foreground)' },
    '.cm-collapsedLines:before': { content: '""', width: '14px', height: '14px', margin: 0, background: 'currentColor', mask: unfoldMark },
    '.cm-collapsedLines:after': { content: 'none' },
    ...findBoxStyles,
    // Where the other side has lines and this one has none.
    '.cm-mergeSpacer': { background: 'color-mix(in srgb, var(--foreground) 3%, transparent)' },
    '.cm-mergeView &.cm-merge-b': { borderLeft: '1px solid var(--border)' },
  }, { dark }), codeHighlighting];
}
