import { expect, it, vi } from 'vitest';
import { appContextMenuOf, appFileMenuItems } from './app-context-menu';
import { hostCatalog } from '../../../../shared/host-localization';

it('passes only shared menu presentation and action ids across the App boundary', () => {
  expect(appContextMenuOf({ x: 10, y: 20, items: [{ id: 'show', label: 'Show App data', enabled: false, click: 'untrusted' }, { type: 'separator' }] }))
    .toEqual({ x: 10, y: 20, items: [{ id: 'show', label: 'Show App data', enabled: false }, { type: 'separator' }] });
});
it('carries submenus as nested items with ids unique across the whole menu', () => {
  expect(appContextMenuOf({ x: 1, y: 2, items: [{ id: 'into', label: 'Turn into', items: [{ id: 'quote', label: 'Quote' }] }] }))
    .toEqual({ x: 1, y: 2, items: [{ id: 'into', label: 'Turn into', items: [{ id: 'quote', label: 'Quote' }] }] });
  expect(() => appContextMenuOf({ x: 1, y: 2, items: [{ id: 'q', label: 'Q' }, { id: 'into', label: 'Turn into', items: [{ id: 'q', label: 'Q' }] }] })).toThrow(/unique/);
  expect(() => appContextMenuOf({ x: 1, y: 2, items: [{ id: 'into', label: 'Turn into', items: [] }] })).toThrow(/non-empty/);
});
it('rejects ambiguous actions and malformed menu coordinates', () => {
  expect(() => appContextMenuOf({ x: NaN, y: 0, items: [] })).toThrow(/finite/);
  expect(() => appContextMenuOf({ x: 1, y: 2, items: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] })).toThrow(/unique/);
});
it('carries a row\'s program for its icon, and drops one of the wrong type without failing the menu', () => {
  expect(appContextMenuOf({ x: 1, y: 2, items: [{ id: 'a', label: 'VS Code', program: 'vscode' }, { id: 'b', label: 'Terminal', program: 7 }] }))
    .toEqual({ x: 1, y: 2, items: [{ id: 'a', label: 'VS Code', program: 'vscode' }, { id: 'b', label: 'Terminal' }] });
});
it('carries fold, alone and a hotkey (API 62), and drops a malformed hotkey or a fold that is not true', () => {
  expect(appContextMenuOf({ x: 1, y: 2, items: [
    { id: 'a', label: 'Rename', fold: true, hotkey: 'F2' },
    { id: 'b', label: 'Another App…', alone: 'Open with another App', hotkey: 'Mod+Click' },
    { id: 'c', label: 'Delete', fold: 'yes', hotkey: 'Ctrl Alt Del!' },
  ] })).toEqual({ x: 1, y: 2, items: [
    { id: 'a', label: 'Rename', fold: true, hotkey: 'F2' },
    { id: 'b', label: 'Another App…', alone: 'Open with another App', hotkey: 'Mod+Click' },
    { id: 'c', label: 'Delete' },
  ] });
});
it('API 68: a menu about an opened file carries its file and what is picked there', () => {
  const place = { at: { lines: '3-4', h: 'abc' } };
  expect(appContextMenuOf({ x: 1, y: 2, items: [], file: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, selection: { text: 'two lines', places: [place] } }))
    .toEqual({ x: 1, y: 2, items: [], file: { ref: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, pick: { text: 'two lines', places: [place] }, place: null } });
  // Where the pointer is, apart from what is selected.
  expect(appContextMenuOf({ x: 1, y: 2, items: [], file: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, place: { at: { lines: '6' } } }).file)
    .toEqual({ ref: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, pick: null, place: { at: { lines: '6' } } });
  expect(() => appContextMenuOf({ x: 1, y: 2, items: [], file: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, place: { lines: '6' } })).toThrow(/place is/);
  // Words alone (a view whose lines are not the file's) are a pick too; nothing picked is the file alone.
  expect(appContextMenuOf({ x: 1, y: 2, items: [], file: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, selection: { text: 'words', code: true } }).file)
    .toEqual({ ref: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, pick: { text: 'words', code: true, places: [] }, place: null });
  expect(appContextMenuOf({ x: 1, y: 2, items: [], file: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' } }).file).toEqual({ ref: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, pick: null, place: null });
  expect(() => appContextMenuOf({ x: 1, y: 2, items: [], selection: { text: 'x' } })).toThrow(/only with its file/);
  expect(() => appContextMenuOf({ x: 1, y: 2, items: [], file: { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: 'f1' }, selection: {} })).toThrow(/places or text/);
});

// The one file menu of an App's file, both hosts (API 68): rows as a reader wants them; the window runs what it has to.
const chatFile = { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f71' };
const named = { conversation: { kind: 'chat', chatId: chatFile.chat } as const, file: { name: 'plan.md', target: `gugu-file://${chatFile.id}` } };
const fileMenu = (args: Record<string, unknown>, at: Parameters<typeof appFileMenuItems>[1] = named, editing?: { canPaste: boolean }) => {
  const run = { copy: vi.fn(), ask: vi.fn(), edit: vi.fn() };
  const rows = appFileMenuItems(appContextMenuOf({ x: 0, y: 0, items: [], file: chatFile, ...args }).file!, at, hostCatalog('en-US'), run, [{ id: 'app:mark', label: 'Mark' }], editing);
  const row = (label: string) => rows.find((r) => r.type !== 'separator' && r.label === label) as { click: () => void; fold?: true };
  return { run, row, labels: rows.map((r) => r.type === 'separator' ? '—' : `${r.label}${r.fold ? '~' : ''}`) };
};
it('API 68 file menu: a selection can be copied, cited or commented on; the links fold; the App\'s rows follow', () => {
  const { run, row, labels } = fileMenu({ selection: { text: 'First', places: [{ at: { lines: '9' } }] }, place: { at: { lines: '3' } } });
  expect(labels).toEqual(['Copy', 'Cite', 'Comment', 'Copy gugu URL~', 'Copy URL & send to…~', 'Mark']);
  row('Copy').click();
  expect(run.copy).toHaveBeenCalledWith('First');
  row('Cite').click();
  expect(run.ask).toHaveBeenCalledWith(expect.objectContaining({ action: 'cite-selection', pick: { text: 'First', places: [{ at: { lines: '9' } }] } }));
  row('Comment').click();
  expect(run.ask).toHaveBeenCalledWith(expect.objectContaining({ action: 'comment-selection', pick: { text: 'First', places: [{ at: { lines: '9' } }] } }));
  // The link is the place under the pointer, never the selection's.
  row('Copy gugu URL').click();
  expect(run.ask).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'copy-resource-url', link: { itemId: chatFile.id, at: { lines: '3' } } }));
});
it('API 68 file menu: nothing selected quotes the file; no conversation, no quote; an editor adds Cut and Paste', () => {
  const none = fileMenu({});
  expect(none.labels).toEqual(['Quote File', 'Copy gugu URL~', 'Copy URL & send to…~', 'Mark']);
  none.row('Quote File').click();
  expect(none.run.ask).toHaveBeenCalledWith(expect.objectContaining({ action: 'quote-file', pick: null }));
  expect(fileMenu({}, { conversation: null, file: { name: 'a.md', target: '/project/a.md' } }).labels).toEqual(['Mark']);
  const editor = fileMenu({ selection: { text: 'line' } }, named, { canPaste: true });
  expect(editor.labels).toEqual(['Cut', 'Copy', 'Cite', 'Comment', 'Paste', 'Undo~', 'Redo~', 'Copy gugu URL~', 'Copy URL & send to…~', 'Select All~', 'Mark']);
  editor.row('Cut').click();
  expect(editor.run.edit).toHaveBeenCalledWith('cut');
});

it('cites and comments on empty cells and slide objects without inventing clipboard text', () => {
  const selection = { places: [{ at: { range: 'Sheet1!B8:B10' }, label: 'B8:B10' }] };
  const { labels, row, run } = fileMenu({ selection });
  expect(labels).toEqual(['Cite', 'Comment', 'Copy gugu URL~', 'Copy URL & send to…~', 'Mark']);
  row('Cite').click();
  row('Comment').click();
  expect(run.ask).toHaveBeenNthCalledWith(1, expect.objectContaining({ action: 'cite-selection', pick: selection }));
  expect(run.ask).toHaveBeenNthCalledWith(2, expect.objectContaining({ action: 'comment-selection', pick: selection }));
  const slide = { at: { slide: '3', shape: '12' } };
  const editor = fileMenu({ selection: { places: [slide] } }, named, { canPaste: true });
  expect(editor.labels.slice(0, 3)).toEqual(['Cite', 'Comment', 'Paste']);
  expect(fileMenu({ place: slide }).labels[0]).toBe('Quote File');
  expect(fileMenu({ selection }, { ...named, conversation: null }).labels).toEqual(['Copy gugu URL~', 'Copy URL & send to…~', 'Mark']);
  expect(fileMenu({ selection }, { ...named, file: null }).labels).toEqual(['Mark']);
});
