/** @jsxImportSource solid-js */
import type { SessionPatch } from '@gugu/session-core/acp';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { expect, it, vi } from 'vitest';
import type { ChatCommands } from '@session-chat/commands';
import { CommandsContext } from '@session-chat/components/contexts/CommandsContext';
import { DiffHeader, DiffLines } from '@session-chat/components/rows/tools/diff/Diff';
import type { PatchLayout } from '@session-chat/components/rows/tools/diff/diff.def';
import type { SharedCaches } from '@session-chat/core/caches';
import type { HighlightResult } from '@session-chat/core/highlight/highlighter';
import type { ChatDiff } from '@session-chat/model';
import { until } from '../../../../tests/support/awaitCondition';

const patch = {
  scope: 'file',
  changes: [{ operation: 'move', oldPath: 'src/old.ts', path: 'src/new.ts' }],
} satisfies SessionPatch;
const section = {
  patch, adds: 2, dels: 1, lang: 'typescript', truncated: false,
  previewRows: [{ type: 'hunk', text: '@@' }, { type: 'add', text: 'let x = 1', newIdx: 3 }],
} satisfies PatchLayout;
const item: ChatDiff = { kind: 'diff', id: 'rename', patches: [patch], status: 'done' };

function mountRoot(): HTMLDivElement {
  const host = document.createElement('div');
  document.body.append(host);
  return host;
}

it('opens the destination of a moved file and replaces counts and failure copy with a pending permission indicator', async () => {
  const open = vi.fn<NonNullable<ChatCommands['onOpenFile']>>();
  const [commands, setCommands] = createSignal<ChatCommands>({ onOpenFile: open });
  const [current, setCurrent] = createSignal(item);
  const host = mountRoot();
  const dispose = render(() => (
    <CommandsContext.Provider value={commands}>
      <DiffHeader item={current()} section={section} headerH={28} hasBody />
    </CommandsContext.Provider>
  ), host);
  try {
    const file = host.querySelector<HTMLButtonElement>('button[data-patch-path="src/new.ts"]');
    if (!file) throw new Error('Missing moved-file button');
    expect(file.textContent).toBe('old.ts → new.ts');
    expect(file.title).toBe('src/new.ts');
    expect(host.textContent).toContain('+2−1');
    file.click();
    expect(open).toHaveBeenCalledExactlyOnceWith({ path: 'src/new.ts', itemId: 'rename', source: 'diff' });

    setCommands({});
    expect(file.disabled).toBe(true);
    setCurrent({ ...item, status: 'error', error: 'Write failed' });
    expect(host.querySelector('[data-slot="tool-call-error"]')?.textContent).toBe('Write failed');
    setCurrent({ ...item, status: 'error', error: 'Write failed', awaitingPermission: true });
    expect(host.querySelector('[data-slot="tool-call-error"]')).toBeNull();
    expect(host.textContent).not.toContain('+2−1');
    expect(host.querySelector('span[aria-label]')).not.toBeNull();
  } finally {
    dispose();
    host.remove();
  }
});

it('highlights only source rows and ignores a highlight that resolved after the preview began running', async () => {
  const slow = Promise.withResolvers<HighlightResult | null>();
  const highlightWhenReady = vi.fn<SharedCaches['highlightWhenReady']>()
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce({ rootStyle: '', lines: [[{ content: 'fresh tokens' }]] });
  const [running, setRunning] = createSignal(false);
  const host = mountRoot();
  const dispose = render(() => (
    <DiffLines running={running()} layout={section} codeLineHeight={() => 18} caches={{ highlightWhenReady }} showMarkers />
  ), host);
  try {
    await until('the source row begins highlighting', () => highlightWhenReady.mock.calls.length === 1);
    expect(highlightWhenReady).toHaveBeenCalledExactlyOnceWith('let x = 1', 'typescript');
    const row = host.querySelector<HTMLElement>('[data-patch-row="add"]');
    expect(row?.getAttribute('data-new-line')).toBe('4');
    expect(row?.textContent).toBe('+let x = 1');

    setRunning(true);
    slow.resolve({ rootStyle: '', lines: [[{ content: 'stale tokens' }]] });
    await slow.promise;
    expect(row?.textContent).toBe('+let x = 1');

    setRunning(false);
    await until('the fresh result is painted', () => row?.textContent === '+fresh tokens');
    expect(highlightWhenReady).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
    host.remove();
  }
});
