import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { ChatComposer } from '@gugu/session-ui/react/components';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { AnnotationTray } from '@renderer/features/sessions/annotations/annotation-tray';
import { TabContent } from '@renderer/features/sessions/diff-view/recorded-diff-tab-view';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@/styles/tokens.css';
import '@/mobile/phone-shell.css';

let harness: ReturnType<typeof createReactHarness> | null = null;
afterEach(() => { harness?.cleanup(); harness = null; });

it('edits and deletes a saved diff comment in the list', async () => {
  await page.viewport(390, 700);
  const id = crypto.randomUUID();
  const draft = sessionAnnotations.forSession(id);
  const first = draft.add({ kind: 'diff', path: 'notes.md', turnId: 'turn', patchIndex: 0, rowIndex: 0, newLine: 2, text: 'Source text', annotation: 'First note' });
  draft.add({ kind: 'diff', path: 'sample.ts', turnId: 'turn', patchIndex: 0, rowIndex: 1, oldLine: 8, text: 'Old line', annotation: 'Diff note' });
  harness = createReactHarness();
  await harness.render(<SessionLocalizationProvider><AnnotationTray conversation={{ kind: 'session', sessionId: id }} onSend={() => {}} enabled /></SessionLocalizationProvider>);
  await act(async () => { await userEvent.click(harness!.container.querySelector('[data-composer-annotations] button')!); });
  const buttons = () => document.querySelectorAll('button[aria-label="Delete comment"],button[aria-label="删除评论"]');
  await until('both diff comments are listed', () => buttons().length === 2);
  await act(async () => { await userEvent.click(document.querySelector('button[aria-label="Edit comment"],button[aria-label="修改评论"]')!); });
  const field = document.querySelector<HTMLTextAreaElement>('[data-annotation-editor] textarea')!;
  expect(field.value).toBe('First note');
  await act(async () => { await userEvent.keyboard(' again{Enter}'); });
  expect(draft.items[0]).toMatchObject({ id: first.id, number: 1, annotation: 'First note again' });
  expect(document.querySelector('[data-annotation-editor]')).toBeNull();
  await act(async () => { await userEvent.click(buttons()[0]!); });
  expect(draft.items.some(item => item.id === first.id)).toBe(false);
  expect(draft.items).toMatchObject([{ kind: 'diff', number: 2, annotation: 'Diff note' }]);
});

it('reopens a diff comment from its number, in place', async () => {
  await page.viewport(800, 600);
  const id = crypto.randomUUID();
  const draft = sessionAnnotations.forSession(id);
  const change = { sessionId: id, turnId: 'turn', path: 'a.ts', patches: [{ scope: 'file' as const, changes: [{ operation: 'modify' as const, path: 'a.ts' }],
    patch: { format: 'git_patch' as const, text: '--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n' } }] };
  const host = { resolvedTabs: [{ tabId: 'diff', kind: 'recorded-diff', isActive: true, resource: { change } }] } as unknown as TabContentProps['host'];
  harness = createReactHarness();
  await harness.render(<SessionLocalizationProvider><TabContent host={host} ctx={{} as TabContentProps['ctx']} /></SessionLocalizationProvider>);
  const root = harness.container;
  await until('the changed lines take comments', () => root.querySelectorAll('[data-diff-add-annotation]').length === 3);
  await act(async () => { root.querySelectorAll<HTMLButtonElement>('[data-diff-add-annotation]')[2]!.click(); });
  await act(async () => { await userEvent.keyboard('Why capitals{Enter}'); });
  const [saved] = draft.items;
  expect(saved).toMatchObject({ kind: 'diff', newLine: 2, annotation: 'Why capitals' });
  const marker = () => root.querySelector<HTMLButtonElement>(`[data-annotation-marker="${saved!.number}"]`);
  await act(async () => { await userEvent.click(marker()!); });
  expect(root.querySelector<HTMLTextAreaElement>('[data-annotation-editor] textarea')!.value).toBe('Why capitals');
  await act(async () => { await userEvent.keyboard(' here{Enter}'); });
  expect(draft.items).toMatchObject([{ id: saved!.id, number: saved!.number, annotation: 'Why capitals here' }]);
  // Pressing another line's + leaves this box without ✓: what was typed stays. ✕ takes it back.
  await act(async () => { await userEvent.click(marker()!); });
  await act(async () => { await userEvent.keyboard(', typed'); });
  await act(async () => { root.querySelector<HTMLButtonElement>('[data-diff-add-annotation]')!.click(); });
  expect(draft.items).toMatchObject([{ id: saved!.id, annotation: 'Why capitals here, typed' }]);
  await act(async () => { await userEvent.click(marker()!); });
  await act(async () => { await userEvent.keyboard(' junk'); });
  await act(async () => { await userEvent.click(root.querySelector('[data-annotation-editor] button[aria-label="Cancel"],[data-annotation-editor] button[aria-label="取消"]')!); });
  expect(draft.items[0]?.annotation).toBe('Why capitals here, typed');
  await act(async () => { await userEvent.click(marker()!); });
  await act(async () => { draft.remove(saved!.id); });
  expect(root.querySelector('[data-annotation-editor]')).toBeNull();
  expect(marker()).toBeNull();
});

// Words in an open box are what the person means to send: nothing waits for ✓, and only cancelling takes them back.
it('sends what stands in an open list editor without ✓, and cancelling gives the words back', async () => {
  await page.viewport(800, 600);
  const id = crypto.randomUUID();
  const draft = sessionAnnotations.forSession(id);
  draft.add({ kind: 'diff', path: 'notes.md', turnId: 'turn', patchIndex: 0, rowIndex: 0, newLine: 2, text: 'Source text', annotation: 'First note' });
  const sent: string[] = [];
  harness = createReactHarness();
  await harness.render(<SessionLocalizationProvider><div style={{ position: 'fixed', bottom: 8, left: 8, display: 'flex', gap: 400 }}>
    <AnnotationTray conversation={{ kind: 'session', sessionId: id }} onSend={() => { sent.push(...draft.items.map(item => item.annotation)); }} enabled />
    <button type="button" data-send onClick={draft.send}>Send</button>
  </div></SessionLocalizationProvider>);
  const list = () => harness!.container.querySelector('[data-composer-annotations] button')!;
  const edit = () => document.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"],button[aria-label="修改评论"]');
  const openEditor = async () => {
    if (!edit()) await act(async () => { await userEvent.click(list()); await until('the list is open', () => !!edit()); });
    await act(async () => { await userEvent.click(edit()!); });
  };
  await openEditor();
  await act(async () => { await userEvent.keyboard(' and more'); });
  await act(async () => { await userEvent.click(harness!.container.querySelector('[data-send]')!); await until('the list closed behind the send', () => !edit()); });
  expect(sent).toEqual(['First note and more']);

  // Reopened, the list shows the words, not a box left open.
  await act(async () => { await userEvent.click(list()); await until('the list is open again', () => !!edit()); });
  expect(document.querySelector('[data-annotation-editor]')).toBeNull();
  await openEditor();
  await act(async () => { await userEvent.keyboard(' junk{Escape}'); });
  expect(draft.items[0]?.annotation).toBe('First note and more');

  // Emptied, there is nothing to save, as with ✓: the comment keeps its words.
  await openEditor();
  await act(async () => { document.querySelector<HTMLTextAreaElement>('[data-annotation-editor] textarea')!.select(); await userEvent.keyboard('{Backspace}'); });
  expect(draft.items[0]?.annotation).toBe('First note and more');
});

it('places one annotation attachment above the phone input with edit and delete for each comment', async () => {
  await page.viewport(390, 700);
  const id = crypto.randomUUID();
  const draft = sessionAnnotations.forSession(id);
  const screenshot = document.createElement('canvas');
  screenshot.width = 400;
  screenshot.height = 300;
  const pixels = screenshot.getContext('2d')!;
  pixels.fillStyle = '#ff0000';
  pixels.fillRect(10, 10, 100, 20);
  const png = await new Promise<Blob>(resolve => screenshot.toBlob(blob => resolve(blob!), 'image/png'));
  for (const n of [1, 2]) draft.add({ kind: 'browser', browserId: 'page', url: 'https://example.org/', selector: '#intro', targetPath: 'p#intro', elementTag: 'p',
    rect: { x: 10, y: 10, width: 100, height: 20 }, viewport: { width: 400, height: 300, scrollX: 0, scrollY: 0 }, text: 'Page quote',
    annotation: 'Browser note', screenshot: new File([png], `browser-comment-${n}.png`, { type: 'image/png' }) });
  const remove = vi.fn();
  harness = createReactHarness();
  await harness.render(<div data-phone-shell className="gugu-skin" style={{ width: 374, margin: 8 }}>
    <SessionLocalizationProvider><ChatComposer mobile canSubmit onSubmit={() => {}}
      attachmentExtra={<AnnotationTray conversation={{ kind: 'session', sessionId: id }} onSend={() => {}} onRemove={remove} enabled />} />
    </SessionLocalizationProvider>
  </div>);
  const attachment = harness.container.querySelector<HTMLElement>('[data-composer-annotations]')!;
  const editor = harness.container.querySelector<HTMLElement>('[data-slot="composer-input"]')!;
  await until('the annotation attachment has layout', () => attachment?.getBoundingClientRect().height > 0);
  expect(attachment.getBoundingClientRect().bottom).toBeLessThanOrEqual(editor.getBoundingClientRect().top);
  expect(attachment.getBoundingClientRect().right).toBeLessThanOrEqual(390);
  expect(attachment.textContent).not.toMatch(/[{}]/);
  await act(async () => {
    await userEvent.click(attachment.querySelector('button')!);
    await until('the annotation list is open', () => document.querySelectorAll('button[aria-label="Edit comment"],button[aria-label="修改评论"]').length === 2);
  });
  const thumbnails = document.querySelectorAll('canvas');
  expect(thumbnails).toHaveLength(2);
  await until('the screenshot crop is drawn', () => thumbnails[0]!.getContext('2d')!.getImageData(48, 36, 1, 1).data[0] === 255);
  expect(document.body.textContent).toContain('<p>');
  expect(document.querySelectorAll('button[aria-label="Delete comment"],button[aria-label="删除评论"]')).toHaveLength(2);
  const ids = draft.items.map(item => item.id);
  await act(async () => {
    await userEvent.keyboard('{Escape}');
    await userEvent.click(attachment.querySelectorAll('button')[1]!);
  });
  expect(draft.items).toHaveLength(0);
  expect(remove.mock.calls.map(([id]) => id)).toEqual(ids);
});
