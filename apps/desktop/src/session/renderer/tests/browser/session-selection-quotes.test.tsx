import { useRef } from 'react';
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createChatContext, createChatState, type ChatView } from '@gugu/session-chat-ui';
import { ThemeProvider } from '@gugu/session-ui/react/primitives';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { readMessageQuote } from '@gugu/core/shared/ui/messageQuote';
import { ContentContextMenuHost } from '@/components/ContentContextMenuHost';
import { i18n } from '@/i18n';
import { AgentConversationComposer, AgentConversationView } from '@renderer/lib/chat/agent-conversation-view';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { useSessionMessageQuotes } from '@renderer/features/sessions/acp/use-session-message-quotes';
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations';
import { useSessionPromptEditor } from '@renderer/features/sessions/acp/use-session-prompt-editor';
import { consumeSessionQuote, getSessionQuote, quotedSessionPrompt, setSessionQuote } from '@renderer/features/sessions/acp/session-quote-draft';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/i18n/registerMessagingCatalog';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@renderer/lib/stores/app-state';

const answer = '我会把时间留给讨论，给每个人一次开口的机会。\n\n**开场 · 5 分钟**\n\n先留五分钟，让大家翻到自己选的那一页。没读完的人也可以现场挑一句。\n\n**讨论 · 30 分钟**\n\n先两人一组，轮流读出选中的句子。每人讲两分钟，对方先听，再提一个问题。\n\n回到大组后，请每组分享一个没谈拢的问题。主持人把这些问题写下来，不急着选出标准答案。\n\n**收尾 · 10 分钟**\n\n再留五分钟，写下今天改变了自己想法的一句话。最后五分钟自愿分享。';

async function selectWords(words: string, occurrence = 0) {
  const root = document.querySelector<HTMLElement>('[data-conversation-text="answer"]')!;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const start = n.textContent!.indexOf(words);
    if (start < 0 || occurrence-- > 0) continue;
    range.setStart(n, start);
    range.setEnd(n, start + words.length);
    break;
  }
  expect(range.toString()).toBe(words);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const rect = range.getBoundingClientRect();
  range.startContainer.parentElement!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
    clientX: rect.left + 1, clientY: rect.top + 1, button: 2 }));
  await page.getByTestId('message-action-menu').getByText('引用', { exact: true }).click();
  await until('context menu closes', () => !document.querySelector('[data-testid="message-action-menu"]'));
}

const marks = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.gg-quote-mark'));
const chips = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.gg-quote-locate'));
const remove = () => page.elementLocator(document.querySelector<HTMLButtonElement>('.gg-quote-remove')!).click();
const ready = (n: number) => until('both ends of each quote are present', () => marks().length === n && chips().length === n);

it('keeps numbered selections paired across the conversation and the composer until the send is accepted', async () => {
  await page.viewport(890, 690);
  await i18n.changeLanguage('zh-CN');
  const context = createChatContext({ locale: () => 'zh-CN', layout: { preset: 'double', agentConversation: true, userGutter: 0 } });
  const state = createChatState(context);
  state.transcript.history.seed([{ id: 'turn', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'ask', seq: 0, role: 'user', text: '第一次办读书会，只有 45 分钟，怎样让每个人都能说上话？' },
    { kind: 'message', id: 'answer', seq: 1, role: 'assistant', text: answer },
  ] }]);
  const store = { sessionId: 'reading', chatState: state, draftText: '', setDraftText() {}, queuedPromptEdit: null,
    changeQueuedPromptEdit() {}, finishQueuedPromptEdit() {} };
  let sent = '';
  function Session() {
    const editor = useRef<PromptEditorRef>(null), view = useRef<ChatView | null>(null);
    const menu = useSessionMessageQuotes(store, editor, {});
    const composer = useSessionPromptEditor(store, editor, () => view.current?.scrollToItem('answer', { align: 'center' }));
    return <><ContentContextMenuHost /><AgentConversationView context={context} state={state}
      commands={{ onMessageTextMount: menu.onMessageTextMount, conversationAgentName: () => '读书会小助手' }}
      onReady={next => { view.current = next; }} composerPlacement="bottom" style={{ position: 'absolute', inset: 0 }}
      composerContent={<AgentConversationComposer above={composer.preview} editorApiRef={editor} canSubmit onSubmit={value => {
        const captured = getSessionQuote(store);
        sent = quotedSessionPrompt(value, captured);
        consumeSessionQuote(store, captured);
      }} />} /></>;
  }
  const harness = createReactHarness();
  document.documentElement.dataset.theme = 'light';
  harness.container.className = 'gugu-skin emlight';
  harness.container.style.cssText = 'position:fixed;inset:0;background:var(--bg)';
  try {
    await renderWithAppProviders(harness, <ThemeProvider theme="light"><SessionLocalizationProvider><Session /></SessionLocalizationProvider></ThemeProvider>);
    await until('answer is mounted', () => !!document.querySelector('[data-conversation-text="answer"]')?.textContent?.includes('每人讲两分钟'));
    const source = document.querySelector('[data-conversation-text="answer"]')!;
    const original = source.textContent;
    await selectWords('每人讲两分钟');
    await ready(1);
    await selectWords('分享一个没谈拢的问题');
    await ready(2);
    expect(source.textContent).toBe(original);
    expect(marks().map(mark => mark.dataset.number)).toEqual(['1', '2']);
    const row = source.closest('[data-item-id]')!.getBoundingClientRect();
    for (const mark of marks()) {
      const rect = mark.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(row.left);
      expect(rect.right).toBeLessThanOrEqual(row.right);
    }
    expect(CSS.highlights.get('gugu-quote-selection')?.size).toBe(2);
    await page.elementLocator(chips()[1]!).click();
    await until('the second marker receives focus', () => document.activeElement === marks()[1]);
    expect(CSS.highlights.get('gugu-quote-focus')?.size).toBe(1);
    await page.elementLocator(marks()[0]!).click();
    expect(document.activeElement).toBe(chips()[0]);
    expect(CSS.highlights.has('gugu-quote-focus')).toBe(false);
    await remove();
    await ready(1);
    expect(chips()[0]!.textContent).toBe('1分享一个没谈拢的问题');
    expect(marks()[0]!.dataset.number).toBe('1');
    await remove();
    await ready(0);
    await selectWords('留五分钟', 1);
    await ready(1);
    await selectWords('留五分钟');
    await ready(2);
    expect(marks()[0]!.getBoundingClientRect().top).toBeGreaterThan(marks()[1]!.getBoundingClientRect().top);
    await selectWords('留五分钟', 1);
    expect(chips()).toHaveLength(2);
    const comments = sessionAnnotations.forSession(store.sessionId);
    const screenshot = comments.add({ kind: 'browser', browserId: 'preview', url: 'notes.html', selector: null, targetPath: null,
      viewport: { width: 400, height: 300, scrollX: 0, scrollY: 0 }, rect: { x: 12, y: 40, width: 110, height: 16 },
      text: 'Plan', annotation: 'Check dates', screenshot: new File([], 'browser-comment-7.png') }, 7);
    await until('both ends follow the immutable screenshot number', () => marks()[0]?.dataset.number === '8' && chips()[1]?.textContent === '9留五分钟');
    comments.remove(screenshot.id);
    await until('removing the screenshot returns the selections to one and two', () => marks()[1]?.dataset.number === '2');
    comments.add(screenshot, 7);
    await until('reinserted screenshot precedes both quotes', () => marks()[1]?.dataset.number === '9');
    await userEvent.keyboard('两段时间可以合并吗？{Enter}');
    await until('the composer submitted', () => !!sent);
    expect(readMessageQuote(sent)).toMatchObject({ selections: [{ number: 8, excerpt: '留五分钟' }, { number: 9, excerpt: '留五分钟' }], body: '两段时间可以合并吗？' });
    await ready(0);
    expect(CSS.highlights.has('gugu-quote-selection')).toBe(false);
  } finally {
    harness.cleanup();
    sessionAnnotations.forSession(store.sessionId).clear();
    setSessionQuote(store, null);
    state.dispose();
    context.dispose();
    document.documentElement.removeAttribute('data-theme');
  }
});
