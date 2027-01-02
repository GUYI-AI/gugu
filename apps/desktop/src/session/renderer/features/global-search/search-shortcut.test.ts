// Mod+Shift+F inside a task searches that task (a removable in-task chip); anywhere else it starts a global search.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { readSearchSession as readSearch, resetSearchSession, searchFromShortcut, updateSearchSession } from './search-session';

const showPanel = vi.fn();
let unregister: () => void;
beforeEach(() => {
  resetSearchSession();
  unregister = commandRegistry.register({ scopeId: 'app', getCommands: () => [{ id: 'app.searchPanel', execute: showPanel }] });
});
afterEach(() => {
  unregister();
  showPanel.mockReset();
});

const task = { taskId: 'task-1', title: 'Release notes' };

it('in a task, starts a search scoped to that task', () => {
  updateSearchSession({ text: 'old words', chips: [{ kind: 'in', chatId: 'grp-1' }] });
  searchFromShortcut(task);
  expect(showPanel).toHaveBeenCalledOnce();
  expect(readSearch()).toMatchObject({ text: '', chips: [{ kind: 'in-task', ...task }] });
});

it('in the task the last search was scoped to, reopens it with its words', () => {
  updateSearchSession({ text: 'deploy', chips: [{ kind: 'in-task', ...task }], facet: 'task' });
  searchFromShortcut(task);
  expect(showPanel).toHaveBeenCalledOnce();
  expect(readSearch()).toMatchObject({ text: 'deploy', chips: [{ kind: 'in-task', ...task }], facet: 'task' });
});

it.each([{ kind: 'in', chatId: 'grp-1' }, { kind: 'in-task', ...task }] as const)('outside a task starts everywhere after $kind', (chip) => {
  updateSearchSession({ text: 'deploy', chips: [chip], facet: 'message', selectedId: 'old' });
  searchFromShortcut(null);
  expect(showPanel).toHaveBeenCalledOnce();
  expect(readSearch()).toEqual({ text: '', chips: [], facet: 'all', selectedId: null });
});
