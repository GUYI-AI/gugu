// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followRendererSession, queryClient } from '@/lib/replica';
import { setLocalePreference } from '@/i18n';
import type { Expert } from '@/lib/experts';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { translateSessionMessage as t } from '@renderer/localization/locale-store';
import { until } from '../../../../../../../../tests/support/awaitCondition';
import { ExpertMarket } from './expert-market';
import '@renderer/lib/stores/app-state';

const row = (id: string, values: Record<string, unknown>) => ({
  id, slug: id, kind: 'expert', profession: 'Role', category: 'engineering', description: `${id} line`, tags: ['a', 'b', 'c'],
  quick_prompts: [`${id} one`, `${id} two`, `${id} three`], summary: `${id} works`, avatar: null, team_lead_id: null, team_member_ids: null,
  owner_user_id: null, name: id, localized: {}, ...values,
});
// Only the database's reply is a fixture; the catalog, its search and the page are real.
const db = vi.hoisted(() => ({ experts: [] as unknown[], uses: [] as unknown[], refused: null as null | Record<string, unknown> }));
vi.mock('@/lib/connection', () => import('../../../../../../../../tests/support/quietConnection'));
vi.mock('@/components/ui/Illustration', () => ({ Illustration: () => null }));
vi.mock('@/lib/supabase', async (original) => {
  const reply = (data: unknown) => {
    const chain = { order: () => chain, abortSignal: () => chain, then: (done: (value: unknown) => unknown) => Promise.resolve(db.refused ? { data: null, error: db.refused } : { data, error: null }).then(done) };
    return chain;
  };
  return {
    ...await original<object>(),
    dataClient: { schema: () => ({ from: (table: string) => ({ select: () => reply(table === 'experts' ? db.experts : db.uses) }) }) },
  };
});

let root: Root;
let host: HTMLDivElement;
const used: { expert: string; prompt?: string }[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  queryClient.clear();
  used.length = 0;
  db.experts = [
    row('reviewer', { name: '代码审查专家', category: 'engineering', tags: ['审查', '安全', '重构'] }),
    row('designer', { name: 'UI 设计师', category: 'product_design', tags: ['设计系统', '组件库', '多端适配'] }),
    row('tester', { name: '测试工程师', category: 'engineering' }),
    row('launch', { kind: 'team', name: '上线护航团', team_lead_id: 'reviewer', team_member_ids: ['tester'] }),
  ];
  db.uses = [{ expert_id: 'designer', used_at: '2026-12-05T01:00:00Z' }];
  db.refused = null;
  followRendererSession('SIGNED_IN', 'expert-market-fixture');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); queryClient.clear(); followRendererSession('SIGNED_OUT', null); vi.unstubAllGlobals(); setLocalePreference('system');
});

function Market({ query = '', installedOnly = false }: { query?: string; installedOnly?: boolean }) {
  const [kind, setKind] = useState<Expert['kind']>('expert');
  return <ExpertMarket query={query} installedOnly={installedOnly} kind={kind} onKindChange={setKind}
    onUse={(expert, prompt) => used.push({ expert: expert.id, ...(prompt && { prompt }) })} />;
}
const render = (props: Parameters<typeof Market>[0] = {}) => act(async () => root.render(
  <QueryClientProvider client={queryClient}><SessionLocalizationProvider><Market {...props} /></SessionLocalizationProvider></QueryClientProvider>));
const cards = () => [...host.querySelectorAll('[data-testid^=expert-market-card-]')].map((card) => card.getAttribute('data-testid')!.slice('expert-market-card-'.length));
const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());

it('lists the experts by category, and the teams under their own kind', async () => {
  await render();
  await until('the experts are listed', () => cards().length > 0);
  // Categories in their fixed order: product design before engineering.
  expect(cards()).toEqual(['designer', 'reviewer', 'tester']);
  expect(host.textContent).toContain(t('expert.category.product_design'));
  await click(host.querySelector('[data-testid=expert-market-kind-team]'));
  expect(cards()).toEqual(['launch']);
  await click(host.querySelector('[data-testid=expert-market-kind-expert]'));
  await click(host.querySelector('[data-testid=expert-market-category-engineering]'));
  expect(cards()).toEqual(['reviewer', 'tester']);
});

it('searches name, profession, category, description and tags; no result names the other kind when it has some', async () => {
  await render({ query: '组件库' });
  await until('the search is applied', () => cards().length > 0);
  expect(cards()).toEqual(['designer']);
  // Nothing among single experts is called 护航; a team is, and the empty list says so.
  await render({ query: '护航' });
  await until('nothing matches among experts', () => !!host.querySelector('[data-testid=expert-market-empty]'));
  expect(host.textContent).toContain(t('expert.tryOther'));
  await click(host.querySelector('[data-testid=expert-market-other-kind]'));
  expect(cards()).toEqual(['launch']);
});

it('a catalog the database refuses says the experts could not be read, not the App market, and offers a retry', async () => {
  db.refused = { message: 'column experts.avatar does not exist', code: '42703', details: null, hint: null };
  await render();
  await until('the failure is shown', () => !!host.querySelector('[role=alert]'));
  expect(host.querySelector('[role=alert]')!.textContent).toContain(t('apps.expertsUnavailable'));
  expect(host.textContent).not.toContain(t('apps.marketUnavailable'));
});

it('installed shows only what the account used or owns', async () => {
  await render({ installedOnly: true });
  await until('the installed ones are listed', () => cards().length > 0);
  expect(cards()).toEqual(['designer']);
});

it('installed with nothing installed and nothing searched says so in one line, without the search hint', async () => {
  db.uses = [];
  await render({ installedOnly: true });
  await until('the empty installed list is shown', () => !!host.querySelector('[data-testid=expert-market-empty]'));
  expect(host.querySelector('[data-testid=expert-market-empty]')!.textContent).toBe(t('expert.noneInstalled'));
  expect(host.textContent).not.toContain(t('expert.tryOther'));
});

it('a card opens its page beside the list; its button and its quick prompts use it', async () => {
  await render();
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  const page = host.querySelector('[data-testid=expert-market-page]')!;
  expect(page.textContent).toContain('reviewer works');
  await click([...page.querySelectorAll('button')].find((button) => button.textContent === 'reviewer two'));
  await click(page.querySelector('[data-testid=expert-market-use]'));
  expect(used).toEqual([{ expert: 'reviewer', prompt: 'reviewer two' }, { expert: 'reviewer' }]);
  await click(host.querySelector('[data-testid=expert-market-kind-team]'));
  await click(host.querySelector('[data-testid=expert-market-card-launch]'));
  const team = host.querySelector('[data-testid=expert-market-page]')!;
  expect(team.textContent).toContain('代码审查专家');
  expect(team.textContent).toContain('测试工程师');
  expect(team.querySelector('[data-testid=expert-market-use]')?.textContent).toBe(t('expert.useTeam'));
});

it('a search that hides the open card closes its page', async () => {
  await render();
  await until('the experts are listed', () => cards().length > 0);
  const panel = () => host.querySelector('[data-testid=expert-market-panel]')!;
  expect(panel().hasAttribute('data-browsing')).toBe(false);
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  expect(host.querySelector('[data-testid=expert-market-page]')).not.toBeNull();
  // An open card puts the panel on the shared list-and-page columns (@@@browse-columns in app-store.css).
  expect(panel().classList.contains('mk-browse-pair')).toBe(true);
  expect(panel().hasAttribute('data-browsing')).toBe(true);
  await render({ query: '护航' });
  await until('nothing matches among experts', () => !!host.querySelector('[data-testid=expert-market-empty]'));
  expect(host.querySelector('[data-testid=expert-market-page]')).toBeNull();
  expect(panel().hasAttribute('data-browsing')).toBe(false);
});

it('reads a platform expert in the UI language where it has that language, and finds it by those words', async () => {
  db.experts = [
    row('designer', { name: 'UI 设计师', profession: '界面设计', category: 'product_design', tags: ['设计系统', '组件库', '多端适配'], localized: { 'en-US': {
      name: 'UI Designer', profession: 'Interface design', description: 'High-fidelity mocks', tags: ['Design systems', 'Component libraries', 'Responsive layout'],
      quick_prompts: ['Draw three screens', 'Set button rules', 'Lay it out on a phone'], summary: 'Asks who it is for first.',
    } } }),
    row('mine', { name: '我的周报助手', owner_user_id: 'owner' }),
  ];
  setLocalePreference('en-US');
  await render({ query: 'responsive' });
  await until('the English words find it', () => cards().length > 0);
  expect(cards()).toEqual(['designer']);
  await click(host.querySelector('[data-testid=expert-market-card-designer]'));
  const page = host.querySelector('[data-testid=expert-market-page]')!;
  expect(page.textContent).toContain('UI Designer');
  expect(page.textContent).toContain('Asks who it is for first.');
  expect(page.textContent).toContain('Lay it out on a phone');
  expect(page.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  // An account's own expert has one language: shown as written.
  await render();
  await until('both are listed', () => cards().length === 2);
  expect(host.textContent).toContain('我的周报助手');
  setLocalePreference('zh-CN');
  await render();
  await until('the Chinese name is back', () => host.textContent!.includes('UI 设计师'));
});
