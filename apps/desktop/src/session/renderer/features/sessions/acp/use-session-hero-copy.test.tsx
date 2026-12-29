// @vitest-environment jsdom
// #2548 the empty session's hero (mock v33 创建智能体): it asks 「新智能体要做什么？」 with a muted line
// 「用一句话描述需求，名称和头像将自动生成」 under it, keeping the suggestion chips.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/i18n/runtime';
import '@/i18n/registerMessagingCatalog';
import { AGENT_NAMING_WINDOW_MS } from '@gugu/core/shared/agentDefaultName';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real zh-CN table, so the test reads the words a person sees.
vi.mock('@renderer/localization/use-session-messages', async () => {
  const { zhCNMessages } = await import('@renderer/localization/messages');
  const table = zhCNMessages as Record<string, string>;
  return {
    useSessionMessages: () => ({
      translate: (key: string) => {
        if (table[key] === undefined) throw new Error(`missing ${key}`);
        return table[key];
      },
    }),
  };
});

const { useSessionHeroCopy } = await import('./use-session-hero-copy');
const { ThreadWelcome } = await import('@renderer/lib/ui/assistant-ui/thread-welcome');

const suggestions = [
  { id: 's1', title: '每周五把群里大家的进度整理成周报', prompt: 'weekly' },
  { id: 's2', title: '帮我查三家竞品的定价，做个对比表', prompt: 'pricing' },
];

const created = Date.parse('2026-12-01T12:00:00Z');
const zh = i18n.cloneInstance({ lng: 'zh-CN' });
function Hero({ title, createdAt, known = true }: { title: string; createdAt?: string; known?: boolean }) {
  const hero = useSessionHeroCopy({ title, createdAt, providerId: 'codex' });
  return <ThreadWelcome {...hero} suggestions={known ? suggestions : undefined} onSelectSuggestion={() => {}} />;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(created);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  host.remove();
});

const welcome = () => host.querySelector<HTMLElement>('[data-slot="aui-thread-welcome"]')!;
const chips = () => [...host.querySelectorAll('[data-slot="aui-thread-welcome-suggestions"] button')].map((chip) => chip.textContent);

const render = async (title: string, createdAt?: string, known = true) => {
  await act(async () => root.render(<I18nextProvider i18n={zh}><Hero title={title} createdAt={createdAt} known={known} /></I18nextProvider>));
};

it('waits, invisible in its place, while the suggestions are not known, then draws whole', async () => {
  await render('', new Date(created).toISOString(), false);
  expect(welcome().className).toContain('invisible');
  expect(welcome().getAttribute('aria-hidden')).toBe('true');
  expect(chips()).toEqual([]);
  await render('', new Date(created).toISOString());
  expect(welcome().className).not.toContain('invisible');
  expect(welcome().hasAttribute('aria-hidden')).toBe(false);
  expect(chips()).toEqual(suggestions.map((suggestion) => suggestion.title));
});

it('asks 新智能体要做什么？ with the muted hint under the title, chips kept', async () => {
  await render('', new Date(created).toISOString());
  expect(welcome().querySelector('h1')?.textContent).toBe('新智能体要做什么？');
  const hint = welcome().querySelector('h1 + p');
  expect(hint?.textContent).toBe('用一句话描述需求，名称和头像将自动生成');
  expect(hint?.className).toBe('text-sm text-foreground-muted');
  expect(chips()).toEqual(suggestions.map((suggestion) => suggestion.title));
});

function expectExistingConversation() {
  expect(welcome().textContent).toContain('暂无消息，发送一条消息开始聊天');
  expect(welcome().textContent).not.toContain('新智能体要做什么');
  expect(welcome().textContent).not.toContain('名称和头像将自动生成');
  expect(chips()).toEqual(suggestions.map((suggestion) => suggestion.title));
}

it('uses the ordinary empty conversation for an existing named agent and for missing creation dates', async () => {
  await render('AI 服务助手', '2026-11-01 12:00:00');
  expectExistingConversation();
  await render('');
  expectExistingConversation();
});

it('drops the generation hint as soon as a name arrives, even during the naming window', async () => {
  const stamp = new Date(created).toISOString();
  await render('Codex 1', stamp);
  expect(welcome().querySelector('h1')).not.toBeNull();
  await render('AI 服务助手', stamp);
  expectExistingConversation();
});

it('updates an untouched default name when the naming window expires', async () => {
  await render('Codex 2', new Date(created).toISOString());
  expect(welcome().querySelector('h1')).not.toBeNull();
  await act(async () => { vi.advanceTimersByTime(AGENT_NAMING_WINDOW_MS); });
  expectExistingConversation();
});
