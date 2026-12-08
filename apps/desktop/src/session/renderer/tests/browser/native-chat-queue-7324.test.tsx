import { createRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ChatComposer, MessageProvider, type ComposerQueuedPrompt, type PromptEditorRef } from '@gugu/session-ui/react/components';
import { i18n } from '@/i18n';
import { registerSessionLocaleResources } from '@renderer/localization/locale-store';
import { nativeComposerAppearance } from '@renderer/lib/chat/native-chat-appearance.css';
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';

const PROMPTS: ComposerQueuedPrompt[] = [
  { id: 'q1', text: '  第一条原文\n保留换行  ', origin: 'typed', sendNowSteers: true },
  { id: 'q2', text: '第二条消息', origin: 'manual', sendNowSteers: false },
];
let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => { root?.unmount(); host?.remove(); root = undefined; host = undefined; });

async function fillEditor(text: string) {
  const input = page.getByTestId('prompt-editor');
  await input.click();
  // 先同步 ProseMirror 的选区,避免聚焦修正覆盖 fill() 只改的 DOM 选区。
  await userEvent.keyboard(navigator.platform.includes('Mac') ? '{Meta>}a{/Meta}' : '{Control>}a{/Control}');
  await input.fill(text);
}

/** Opens the tray and waits out its opening, so a click lands where the row comes to rest. */
async function openTray(tab: HTMLButtonElement) {
  tab.click();
  await until('the tray opens', () => tab.getAttribute('aria-expanded') === 'true');
  await untilStable('the tray has opened', () => tab.parentElement!.getBoundingClientRect().height);
}

async function mount(prompts = PROMPTS, width = 640, locale = 'zh-CN', open = true, trayKey?: string) {
  registerSessionLocaleResources();
  const t = i18n.getFixedT(locale, 'session');
  const onEdit = vi.fn(); const onDelete = vi.fn(); const onReorder = vi.fn();
  const onSendNow = vi.fn(); const onCancelAndSend = vi.fn(); const onStop = vi.fn();
  let replace!: (prompts: ComposerQueuedPrompt[]) => void;
  const editor = createRef<PromptEditorRef>();
  function Harness() {
    const [queue, setQueue] = useState(prompts);
    replace = setQueue;
    return <MessageProvider locale={locale} translate={(key, values) => t(key, { ...values, interpolation: { prefix: '{', suffix: '}' } })}>
      <ChatComposer isWorking canSubmit editorApiRef={editor}
        queuedPrompts={queue} onSubmit={() => {}} onSubmitWhileWorking={() => {}} onStop={onStop}
        onEditQueuedPrompt={(id, text) => { onEdit(id, text); setQueue((q) => q.map((p) => p.id === id ? { ...p, text } : p)); }}
        onDeleteQueuedPrompt={(id) => { onDelete(id); setQueue((q) => q.filter((p) => p.id !== id)); }}
        onReorderQueuedPrompts={(ids) => { onReorder(ids); setQueue((q) => ids.map((id) => q.find((p) => p.id === id)!)); }}
        onSendQueuedPromptNow={onSendNow} onCancelAndSendQueuedPrompt={onCancelAndSend} queueTrayKey={trayKey} />
    </MessageProvider>;
  }
  host = document.createElement('div');
  host.className = `gugu-skin emlight ${nativeComposerAppearance}`;
  host.style.width = `${width}px`;
  document.body.append(host);
  root = createRoot(host); root.render(<Harness />);
  await until('the real composer and queue mount', () => host!.querySelector('[data-slot="composer-bar"]') != null && host!.querySelector('[data-slot="composer-queued-prompts"]') != null);
  const row = (id: string) => host!.querySelector<HTMLElement>(`[data-queued-prompt-id="${id}"]`)!;
  const tab = () => host!.querySelector<HTMLButtonElement>('[data-slot="composer-queued-prompts"] > button')!;
  if (open) await openTray(tab());
  return { row, tab, replace, onEdit, onDelete, onReorder, onSendNow, onCancelAndSend, onStop, editor };
}

it('opens into a tray on the composer with separate steer/send actions', async () => {
  await mount();
  const band = host!.querySelector<HTMLElement>('[data-slot="composer-queued-prompts"]')!;
  const sends = [
    page.getByRole('button', { name: '现在插入第 1 条排队消息', exact: true }).query(),
    page.getByRole('button', { name: '立即发送第 2 条排队消息', exact: true }).query(),
  ];
  expect(sends.map((b) => b?.textContent)).toEqual(['插入', '立即发送']);
  expect(band.getAttribute('role')).toBe('region');
  expect(band.getAttribute('aria-label')).toBe('排队消息 (2)');
  expect(getComputedStyle(band).borderBottomWidth).toBe('0px');
  // The tray's lower edge is tucked into the composer's top border.
  expect(band.getBoundingClientRect().bottom).toBeGreaterThan(host!.querySelector('[data-slot="composer-bar"]')!.getBoundingClientRect().top);
  expect(getComputedStyle(host!.querySelector('[data-slot="composer-bar"]')!).borderTopLeftRadius).toBe('24px');
});

it('edits from the real menu, saving the original message without changing queue order', async () => {
  const h = await mount();
  await page.getByRole('button', { name: '第 1 条排队消息的操作' }).click();
  await page.getByRole('menuitem', { name: '编辑第 1 条提示' }).click();
  const input = page.getByTestId('prompt-editor');
  await until('the queue text reaches the same main editor', () => h.editor.current?.getText() === PROMPTS[0].text);
  expect(host!.querySelector('textarea')).toBeNull();
  expect(host!.querySelectorAll('[contenteditable="true"]')).toHaveLength(1);
  expect(h.row('q1').contains(input.query())).toBe(false);
  await fillEditor('  修改后仍排队\n第二行  ');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  expect(h.onEdit).toHaveBeenCalledExactlyOnceWith('q1', '  修改后仍排队\n第二行  ');
  expect([...host!.querySelectorAll<HTMLElement>('[data-queued-prompt-id]')].map((r) => r.dataset.queuedPromptId)).toEqual(['q1', 'q2']);
  expect(h.onSendNow).not.toHaveBeenCalled();
});

it('cancel and IME Enter never commit; blank edits cannot be saved', async () => {
  const h = await mount();
  h.row('q1').querySelector<HTMLButtonElement>('button[title]')!.click();
  const input = page.getByTestId('prompt-editor');
  await until('main editor switches to queue text', () => h.editor.current?.getText() === PROMPTS[0].text);
  await fillEditor('中文输入中');
  input.query()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
  expect(h.onEdit).not.toHaveBeenCalled();
  await fillEditor('  ');
  expect((page.getByRole('button', { name: '保存', exact: true }).query() as HTMLButtonElement).disabled).toBe(true);
  await fillEditor('不保存');
  await userEvent.keyboard('{Escape}');
  expect(h.onEdit).not.toHaveBeenCalled();
  expect(h.row('q1').textContent).toContain('第一条原文');
});

it.each([
  { locale: 'zh-CN', steer: '现在插入第 1 条排队消息', send: '立即发送第 2 条排队消息', steerTitle: '不中断智能体，它会在下一步看到此消息', sendTitle: '会取消正在进行的回复' },
  { locale: 'en-US', steer: 'Insert queued message 1 now', send: 'Send now: queued message 2', steerTitle: 'Does not stop the agent; it sees this at its next step', sendTitle: 'Cancels the reply in progress' },
])('triggers each real action by its accessible name and queue position in $locale', async ({ locale, steer, send, steerTitle, sendTitle }) => {
  const h = await mount(PROMPTS, 640, locale);
  const steerButton = page.getByRole('button', { name: steer, exact: true });
  const sendButton = page.getByRole('button', { name: send, exact: true });
  expect(steerButton.query()).not.toBeNull();
  expect(sendButton.query()).not.toBeNull();
  expect(steerButton.query()!.getAttribute('title')).toBe(steerTitle);
  expect(sendButton.query()!.getAttribute('title')).toBe(sendTitle);
  await steerButton.click();
  expect(h.onSendNow).toHaveBeenCalledExactlyOnceWith('q1');
  await sendButton.click();
  expect(h.onSendNow).toHaveBeenNthCalledWith(2, 'q2');
  expect(h.onSendNow).toHaveBeenCalledTimes(2);
  expect(h.onStop).not.toHaveBeenCalled();
});

it('deletes only the selected ID and updates the remaining action position', async () => {
  const h = await mount();
  await page.getByRole('button', { name: '第 1 条排队消息的操作' }).click();
  await page.getByRole('menuitem', { name: '删除排队提示' }).click();
  await until('only selected queue entry is removed', () => h.row('q1') == null);
  expect(h.onDelete).toHaveBeenCalledExactlyOnceWith('q1');
  expect(h.row('q2')).not.toBeNull();
  expect(page.getByRole('button', { name: '立即发送第 1 条排队消息', exact: true }).query()).not.toBeNull();
  expect(page.getByRole('button', { name: '立即发送第 2 条排队消息', exact: true }).query()).toBeNull();
});

it('reorders with the keyboard and actual drag events', async () => {
  const h = await mount();
  const handle = h.row('q1').querySelector<HTMLButtonElement>('button[aria-label="重新排序第 1 条提示"]')!;
  handle.focus(); await userEvent.keyboard('{ArrowDown}');
  expect(h.onReorder).toHaveBeenLastCalledWith(['q2', 'q1']);
  await until('keyboard order rendered', () => host!.querySelector<HTMLElement>('[data-queued-prompt-id]')?.dataset.queuedPromptId === 'q2');
  expect(page.getByRole('button', { name: '立即发送第 1 条排队消息', exact: true }).query()).not.toBeNull();
  expect(page.getByRole('button', { name: '现在插入第 2 条排队消息', exact: true }).query()).not.toBeNull();
  const dataTransfer = new DataTransfer();
  expect(h.row('q1').draggable).toBe(true);
  h.row('q1').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
  await until('drag is genuinely active', () => h.row('q1').hasAttribute('data-dragging'));
  const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer });
  h.row('q2').dispatchEvent(over);
  expect(over.defaultPrevented).toBe(true);
  h.row('q2').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
  expect(h.onReorder).toHaveBeenLastCalledWith(['q1', 'q2']);
});

it('drops an editor when its real queued item is removed', async () => {
  const h = await mount();
  h.row('q1').querySelector<HTMLButtonElement>('button[title]')!.click();
  await until('queue edit mode begins', () => page.getByRole('button', { name: '保存', exact: true }).query() != null);
  h.replace([PROMPTS[1]]);
  await until('removed message exits edit mode', () => page.getByRole('button', { name: '保存', exact: true }).query() == null);
  expect(h.onEdit).not.toHaveBeenCalled();
});

it.each([194, 560])('keeps a single long queued prompt and both actions within the tray at %ipx', async (width) => {
  const h = await mount([{ ...PROMPTS[0], text: '这条待发送消息很长。'.repeat(60) }], width);
  const row = h.row('q1');
  await userEvent.hover(row);
  const bounds = row.closest('[role="list"]')!.getBoundingClientRect();
  const send = page.getByRole('button', { name: '现在插入第 1 条排队消息', exact: true });
  const menu = page.getByRole('button', { name: '第 1 条排队消息的操作' });
  for (const button of [send.element(), menu.element()]) {
    const box = button.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(bounds.left);
    expect(box.right).toBeLessThanOrEqual(bounds.right);
  }
  await menu.click();
  await expect.element(page.getByRole('menuitem', { name: '删除排队提示' })).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await send.click();
  expect(h.onSendNow).toHaveBeenCalledExactlyOnceWith('q1');
});

it.each([194, 640])('keeps long queue text clear of actions and bounds many entries at %ipx', async (width) => {
  const prompts = Array.from({ length: 18 }, (_, i) => ({ ...PROMPTS[0], id: `q${i}`, text: '很长的排队消息 '.repeat(60) }));
  const h = await mount(prompts, width);
  const row = h.row('q0');
  const text = row.querySelector<HTMLButtonElement>('button[title]')!;
  const send = page.getByRole('button', { name: '现在插入第 1 条排队消息', exact: true }).query()!;
  expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(send.getBoundingClientRect().left);
  const list = host!.querySelector<HTMLElement>('[role="list"]')!;
  expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
  expect(list.getBoundingClientRect().height).toBeLessThanOrEqual(innerHeight * .3 + 1);
  expect(list.scrollWidth).toBe(list.clientWidth);
});

it('restores the main draft after either saving or cancelling the queue edit', async () => {
  const h = await mount();
  await until('main editor is ready', () => h.editor.current != null);
  h.editor.current!.setText('原来正在写的草稿\n第二行');
  await page.getByRole('button', { name: '编辑第 1 条提示', exact: true }).click();
  await until('queue edit loaded', () => h.editor.current?.getText() === PROMPTS[0].text);
  await fillEditor('取消的修改');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await until('cancel restores the original draft', () => h.editor.current?.getText() === '原来正在写的草稿\n第二行');
  expect(h.onEdit).not.toHaveBeenCalled();
  await page.getByRole('button', { name: '编辑第 1 条提示', exact: true }).click();
  await until('second edit loaded', () => h.editor.current?.getText() === PROMPTS[0].text);
  await fillEditor('保存后的消息');
  await userEvent.keyboard('{Enter}');
  expect(h.onEdit).toHaveBeenCalledExactlyOnceWith('q1', '保存后的消息');
  await until('save restores the original draft', () => h.editor.current?.getText() === '原来正在写的草稿\n第二行');
});

it('keeps an asynchronous runtime edit in the main editor until acknowledgement, including a failed save', async () => {
  registerSessionLocaleResources();
  const t = i18n.getFixedT('zh-CN', 'session');
  const editor = createRef<PromptEditorRef>();
  const submit = vi.fn(); const finish = vi.fn();
  let acknowledge!: (success: boolean) => void;
  function Controlled() {
    const [edit, setEdit] = useState<{ id: string; text: string; originalDraftText: string; pending: boolean } | null>(null);
    acknowledge = (success) => setEdit((e) => success ? null : e ? { ...e, pending: false } : null);
    return <MessageProvider locale="zh-CN" translate={(key, values) => t(key, { ...values, interpolation: { prefix: '{', suffix: '}' } })}>
      <ChatComposer isWorking editorApiRef={editor} onSubmit={submit} onSubmitWhileWorking={submit}
        queuedPrompts={PROMPTS} queuedPromptEdit={edit} onEditQueuedPrompt={() => {}}
        onDeleteQueuedPrompt={() => {}} onReorderQueuedPrompts={() => {}} onSendQueuedPromptNow={() => {}}
        onBeginEditQueuedPrompt={(id) => setEdit({ id, text: PROMPTS[0].text, originalDraftText: '原草稿', pending: false })}
        onChangeQueuedPromptEdit={(text) => setEdit((e) => e ? { ...e, text } : null)}
        onFinishQueuedPromptEdit={(text) => { finish(text); setEdit((e) => e ? { ...e, pending: true } : null); }} />
    </MessageProvider>;
  }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); root.render(<Controlled />);
  await until('controlled composer ready', () => editor.current != null);
  await openTray(host!.querySelector<HTMLButtonElement>('[data-slot="composer-queued-prompts"] > button')!);
  editor.current!.setText('原草稿');
  await page.getByRole('button', { name: '编辑第 1 条提示', exact: true }).click();
  await until('controlled queued text loaded', () => editor.current?.getText() === PROMPTS[0].text);
  await fillEditor('未确认的修改');
  await userEvent.keyboard('{Enter}');
  expect(finish).toHaveBeenCalledExactlyOnceWith('未确认的修改');
  expect(editor.current!.getText()).toBe('未确认的修改');
  expect(submit).not.toHaveBeenCalled();
  acknowledge(false);
  await until('failed save is editable again', () => page.getByTestId('prompt-editor').query()?.getAttribute('contenteditable') === 'true');
  expect(editor.current!.getText()).toBe('未确认的修改');
  acknowledge(true);
  await until('acknowledged save restores original draft', () => editor.current?.getText() === '原草稿');
});

it('keeps a not-yet-connected queue entry read-only without restoring an inline editor', async () => {
  const h = await mount([{ ...PROMPTS[0], locked: true }, PROMPTS[1], { id: 'q3', text: '第三条', origin: 'manual' }]);
  // Positive control: the unlocked rows of this same band keep every action.
  expect(h.row('q2').querySelectorAll('button').length).toBeGreaterThanOrEqual(4);
  expect(h.row('q2').draggable).toBe(true);
  expect(h.row('q1').querySelector('button')).toBeNull();
  expect(h.row('q1').textContent).toContain('第一条原文');
  expect(h.row('q1').draggable).toBe(false);
  h.row('q1').querySelector<HTMLElement>('[data-locked="true"]')!.click();
  expect(host!.querySelector('textarea')).toBeNull();
  for (const handler of [h.onEdit, h.onDelete, h.onReorder, h.onSendNow]) expect(handler).not.toHaveBeenCalled();
});

it('reorders real queue ids around a locked startup display entry', async () => {
  const h = await mount([PROMPTS[0], { id: 'startup', text: 'waiting for runtime identity', origin: 'manual', locked: true }, PROMPTS[1]]);
  const handle = h.row('q1').querySelector<HTMLButtonElement>('button[aria-label="重新排序第 1 条提示"]')!;
  handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  expect(h.onReorder).toHaveBeenLastCalledWith(['q2', 'q1']);
  expect(h.row('startup').querySelector('button')).toBeNull();
});

it('is a tag on the composer by default: the first prompt, and the count only for more than one', async () => {
  const h = await mount(PROMPTS, 640, 'zh-CN', false);
  const band = host!.querySelector<HTMLElement>('[data-slot="composer-queued-prompts"]')!;
  expect(h.tab().getAttribute('aria-expanded')).toBe('false');
  expect(h.tab().textContent).toBe('第一条原文\n保留换行 · 共 2 条');
  expect(band.querySelector('[role="list"]')!.parentElement!.inert).toBe(true);
  // The tag is as wide as its own line: the folded rows (one of them long) add nothing.
  const line = [...h.tab().children].reduce((sum, child) => sum + child.getBoundingClientRect().width, 0);
  expect(band.getBoundingClientRect().width).toBeLessThan(line + 12 + 8 + 4 * 8 + 4);
  // The words end 8px before the arrow, with or without the count.
  const gapToArrow = () => {
    const arrow = h.tab().lastElementChild!;
    return arrow.getBoundingClientRect().left - arrow.previousElementSibling!.getBoundingClientRect().right;
  };
  expect(gapToArrow()).toBeCloseTo(8, 0);
  h.replace([PROMPTS[1]]);
  await until('one prompt shows no count', () => h.tab().textContent === '第二条消息');
  expect(gapToArrow()).toBeCloseTo(8, 0);
  // The first prompt's words are at most 200px wide.
  h.replace([{ ...PROMPTS[1], text: '很长的排队消息 '.repeat(40) }]);
  await until('long text ellipsized', () => h.tab().firstElementChild?.nextElementSibling?.getBoundingClientRect().width === 200);
});

it('never opens by itself; once opened it stays open until the queue is empty', async () => {
  const h = await mount(PROMPTS, 640, 'zh-CN', false);
  h.replace([...PROMPTS, { id: 'q3', text: '第三条', origin: 'typed' }]);
  await until('the count says three', () => h.tab().textContent?.includes('共 3 条') === true);
  expect(h.tab().getAttribute('aria-expanded')).toBe('false');
  expect(h.tab().querySelector('[data-flash]')).not.toBeNull();
  h.tab().click();
  await until('opened', () => h.tab().getAttribute('aria-expanded') === 'true');
  expect(h.tab().textContent).toBe('3 条待发送 · 拖动排序');
  h.replace([PROMPTS[0]]);
  await until('one left', () => h.tab().textContent === '1 条待发送');
  // One prompt has nothing to be ordered against: its row starts with its words, no grip.
  expect(h.row('q1').firstElementChild?.getAttribute('title')).toBe('编辑第 1 条提示');
  expect(h.tab().getAttribute('aria-expanded')).toBe('true');
  h.replace([]);
  await until('the tray goes with the queue', () => host!.querySelector('[data-slot="composer-queued-prompts"]') == null);
  h.replace([PROMPTS[1]]);
  await until('a new queue starts folded', () => h.tab()?.getAttribute('aria-expanded') === 'false');
});

it('offers send-now in the menu only where the hover button inserts', async () => {
  const h = await mount();
  await page.getByRole('button', { name: '第 1 条排队消息的操作' }).click();
  const items = () => [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
  await until('first menu open', () => items().length === 3);
  expect(items()).toEqual(['立即发送会取消正在进行的回复', '编辑', '删除']);
  await page.getByRole('menuitem', { name: /^立即发送/ }).click();
  expect(h.onCancelAndSend).toHaveBeenCalledExactlyOnceWith('q1');
  expect(h.onSendNow).not.toHaveBeenCalled();
  await page.getByRole('button', { name: '第 2 条排队消息的操作' }).click();
  await until('second menu open', () => items().length === 2);
  expect(items()).toEqual(['编辑', '删除']);
});

it('keeps a tray opened by hand open when its session comes back, until its queue empties', async () => {
  const away = () => { root?.unmount(); host?.remove(); root = undefined; host = undefined; };
  let h = await mount(PROMPTS, 640, 'zh-CN', true, 'session-a');
  away();
  h = await mount(PROMPTS, 640, 'zh-CN', false, 'session-a');
  expect(h.tab().getAttribute('aria-expanded')).toBe('true');
  away();
  h = await mount(PROMPTS, 640, 'zh-CN', false, 'session-b');
  expect(h.tab().getAttribute('aria-expanded')).toBe('false');
  away();
  h = await mount(PROMPTS, 640, 'zh-CN', false, 'session-a');
  h.replace([]);
  await until('the queue empties', () => host!.querySelector('[data-slot="composer-queued-prompts"]') == null);
  h.replace([PROMPTS[1]]);
  await until('the next queue starts folded', () => h.tab()?.getAttribute('aria-expanded') === 'false');
});
