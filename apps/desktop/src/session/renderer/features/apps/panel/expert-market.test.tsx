// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followRendererSession, queryClient } from '@/lib/replica';
import { setLocalePreference } from '@/i18n';
import type { Expert } from '@/lib/experts';
import { installIdentityDirectoryBridge, publishIdentityDirectory, type IdentityDirectorySnapshot } from '@/lib/identityDirectoryBridge';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { translateSessionMessage as t } from '@renderer/localization/locale-store';
import { until } from '../../../../../../../../tests/support/awaitCondition';
import { currentAppsLocation } from '@renderer/features/apps/apps-location';
import { ExpertMarket } from './expert-market';
import type { Forging } from './expert-forge';
import '@renderer/lib/stores/app-state';

const row = (id: string, values: Record<string, unknown>) => ({
  id, slug: id, kind: 'expert', profession: 'Role', category: 'engineering', description: `${id} line`, tags: ['a', 'b', 'c'],
  quick_prompts: [`${id} one`, `${id} two`, `${id} three`], summary: `${id} works`, avatar: null, team_lead_id: null, team_member_ids: null,
  owner_user_id: null, name: id, localized: {}, ...values,
});
// Only the database's reply is a fixture; the catalog, its search and the page are real.
const db = vi.hoisted(() => ({ experts: [] as unknown[], uses: [] as unknown[], refused: null as null | Record<string, unknown> }));
vi.mock('@/lib/connection', () => import('../../../../../../../../tests/support/quietConnection'));
const mine = vi.hoisted(() => ({
  agents: [{ id: 'agent-notes', display_name: '发版助手', avatar: null }, { id: 'agent-away', display_name: '周报', avatar: null }],
  skills: [{ id: 's1', name: 'release-notes', description: 'Writes notes', enabled: true, dir: '/skills/release-notes', source: { kind: 'market', id: 'acme/kit/release-notes', repo: 'acme/kit', commit: 'c1' } }, { id: 's2', name: 'switched-off', description: '', enabled: false, dir: '/skills/off', source: { kind: 'folder', path: '/skills/off' } }],
}));
vi.mock('@/lib/ownedAgents', async () => {
  const { replica } = await import('@/lib/replica');
  return { ownedAgents: replica({ name: 'ownedAgents', scope: 'account', fresh: Infinity, toldBy: 'log', read: async () => mine.agents.map((agent) => agent.id) }) };
});
vi.mock('@/hooks/useAgentDisplayStatus', () => ({ useAgentDisplayStatuses: () => ({ 'agent-away': 'offline' }), useAgentRecentActivity: () => ({}) }));
vi.mock('@renderer/features/apps/installed/use-skill-library', () => ({ useSkillLibrary: () => ({ list: { state: 'value', value: mine.skills } }) }));
const clipboard = vi.hoisted(() => ({ write: vi.fn(async (_text: string) => {}) }));
vi.mock('@/lib/copyTextWithFeedback', () => ({ copyTextWithFeedback: clipboard.write }));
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
let reducedMotion: boolean;
const used: { expert: string; prompt?: string }[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // Reduced motion unless a test says otherwise: jsdom has no `Element.animate`.
  reducedMotion = true;
  vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion, addEventListener: () => {}, removeEventListener: () => {} }));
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
  installIdentityDirectoryBridge();
  publishIdentityDirectory(Object.fromEntries(mine.agents.map((agent) => [agent.id, agent])) as unknown as IdentityDirectorySnapshot, null);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); queryClient.clear(); followRendererSession('SIGNED_OUT', null); vi.unstubAllGlobals(); setLocalePreference('system');
});

function Market({ query = '', installedOnly = false }: { query?: string; installedOnly?: boolean }) {
  const [kind, setKind] = useState<Expert['kind']>('expert');
  const [forging, setForging] = useState<Forging | null>(null);
  return <ExpertMarket query={query} installedOnly={installedOnly} kind={kind} onKindChange={setKind} forging={forging} onForge={setForging}
    onUse={(expert, prompt) => used.push({ expert: expert.id, ...(prompt && { prompt }) })} />;
}
const render = (props: Parameters<typeof Market>[0] = {}) => act(async () => root.render(
  <QueryClientProvider client={queryClient}><SessionLocalizationProvider><Market {...props} /></SessionLocalizationProvider></QueryClientProvider>));
const cards = () => [...host.querySelectorAll('[data-testid^=expert-market-card-]')].map((card) => card.getAttribute('data-testid')!.slice('expert-market-card-'.length));
/** What the market opens an item in, over the page. */
const dialog = () => document.querySelector('[data-testid=market-detail-dialog]');
const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());

it('lists the experts in the catalog\'s order, and the teams under their own kind', async () => {
  await render();
  await until('the experts are listed', () => cards().length > 0);
  expect(cards()).toEqual(['reviewer', 'designer', 'tester']);
  await click(host.querySelector('[data-testid=expert-market-kind-team]'));
  expect(cards()).toEqual(['launch']);
});

it('offers no team kind while the market has no teams', async () => {
  db.experts = [row('reviewer', {})];
  await render();
  await until('the expert is listed', () => cards().length > 0);
  expect(host.querySelector('[data-testid=expert-market-kind-team]')).toBeNull();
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

it('a card opens in a dialog; its button and its quick prompts use it', async () => {
  await render();
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  const page = dialog()!;
  expect(page.textContent).toContain('reviewer works');
  await click([...page.querySelectorAll('button')].find((button) => button.textContent === 'reviewer two'));
  await click(page.querySelector('[data-testid=expert-market-use]'));
  expect(used).toEqual([{ expert: 'reviewer', prompt: 'reviewer two' }, { expert: 'reviewer' }]);
  await click(dialog()!.querySelector('[data-testid=page-modal-close]'));
  await until('the dialog is closed', () => !dialog());
  await click(host.querySelector('[data-testid=expert-market-kind-team]'));
  await click(host.querySelector('[data-testid=expert-market-card-launch]'));
  const team = dialog()!;
  expect(team.textContent).toContain('代码审查专家');
  expect(team.textContent).toContain('测试工程师');
  expect(team.querySelector('[data-testid=expert-market-use]')?.textContent).toBe(t('expert.useTeam'));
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
  const page = dialog()!;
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

const prompt = () => host.querySelector('[data-testid=expert-forge-prompt]')!.textContent!;
const material = (key: string) => host.querySelector<HTMLButtonElement>(`[data-testid="expert-forge-material-${key}"]`);
const shelf = (name: string) => host.querySelector(`[data-testid=expert-forge-shelf-${name}]`);
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

it('the forge copies exactly the prompt it shows, made of what was picked', async () => {
  setLocalePreference('zh-CN');
  clipboard.write.mockClear();
  await render();
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-forge]'));
  const copy = host.querySelector<HTMLButtonElement>('[data-testid=expert-forge-copy]')!;
  await until('my agents are listed', () => !!material('agent:agent-notes'));
  expect(copy.disabled).toBe(true);
  // An agent on a computer that is off cannot be asked; a skill switched off is not offered.
  expect(material('agent:agent-away')!.disabled).toBe(true);
  await click(material('agent:agent-notes'));
  await click(shelf('skills'));
  expect(material('agent:agent-notes')).toBeNull();
  expect(material('skill:s2')).toBeNull();
  await click(material('skill:s1'));
  await click(shelf('experts'));
  await click(material('expert:reviewer'));
  await type(host.querySelector('[data-testid=expert-forge-goal]')!, '写更新公告');
  expect(prompt()).toBe(`帮我做一个新专家。

用来：写更新公告

参考这些专家：
- 代码审查专家（expert_id: reviewer）

把这些技能的 SKILL.md 全文一起存进专家（从文件夹读，这台电脑上没有就从链接取）：
- release-notes（/skills/release-notes, https://skills.sh/acme/kit/release-notes）

先给这些智能体发消息，问它们：这类活你怎么做，我纠正过你什么，各举一个例子。
- 发版助手（aid:agent-notes）

给它画一张头像：扁平插画，人物头像，脸要大，纯色背景。

只留用得上的做法。说法有冲突的，列出来问我。
写好连头像一起给我看，我同意了再用咕咕自带的 expert_save 工具保存。`);
  await click(copy);
  expect(clipboard.write).toHaveBeenCalledWith(prompt());
  expect(copy.textContent).toBe(t('forge.copied'));
  expect(host.querySelectorAll('[data-testid=expert-forge-collage] > *')).toHaveLength(3);
  // One face of all three; changing the prompt takes it apart, since what was copied is no longer what is shown.
  await click(material('expert:reviewer'));
  expect(host.querySelector('[data-testid=expert-forge-collage]')).toBeNull();
  await click(host.querySelector('[data-material="skill:s1"] button'));
  expect(prompt()).not.toContain('release-notes');
  expect(copy.textContent).toBe(t('forge.copy'));
});

it('the picked faces fly into one, a strip and its picture each; a goal alone makes no face', async () => {
  reducedMotion = false;
  const animate = vi.fn();
  Object.assign(Element.prototype, { animate });
  try {
    await render();
    await until('the experts are listed', () => cards().length > 0);
    await click(host.querySelector('[data-testid=expert-market-forge]'));
    const copy = host.querySelector('[data-testid=expert-forge-copy]')!;
    await type(host.querySelector('[data-testid=expert-forge-goal]')!, 'release notes');
    await click(copy);
    expect(copy.textContent).toBe(t('forge.copied'));
    expect(host.querySelector('[data-testid=expert-forge-collage]')).toBeNull();
    await click(shelf('experts'));
    await click(material('expert:reviewer'));
    await click(material('expert:designer'));
    await click(copy);
    expect(host.querySelectorAll('[data-testid=expert-forge-collage] > *')).toHaveLength(2);
    expect(animate).toHaveBeenCalledTimes(4);
  } finally { Reflect.deleteProperty(Element.prototype, 'animate'); }
});

it('the forge leads to the skill market, also with no skill yet, and a search looks through every shelf', async () => {
  setLocalePreference('zh-CN');
  const skills = mine.skills;
  mine.skills = [];
  try {
    await render();
    await until('the experts are listed', () => cards().length > 0);
    await click(host.querySelector('[data-testid=expert-market-forge]'));
    await click(shelf('skills'));
    expect(host.textContent).toContain(t('forge.noSkills'));
    await click(host.querySelector('[data-testid=expert-forge-skill-market]'));
    expect(currentAppsLocation().tab).toBe('skills');
  } finally { mine.skills = skills; }
  await render({ query: 'release' });
  expect(shelf('skills')).toBeNull();
  expect(material('skill:s1')).not.toBeNull();
  await render({ query: '审查' });
  expect(material('skill:s1')).toBeNull();
  expect(material('expert:reviewer')).not.toBeNull();
});

it('one of the account\'s own experts is updated; a market expert is a reference', async () => {
  setLocalePreference('zh-CN');
  db.experts = [row('reviewer', { name: '代码审查专家' }), row('own', { slug: null, name: '发版文案', owner_user_id: 'owner' })];
  await render();
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-card-own]'));
  const forgeWith = () => document.querySelector('[data-testid=expert-market-forge-with]')!;
  expect(forgeWith().textContent).toBe(t('forge.update'));
  await click(forgeWith());
  await until('the dialog is closed', () => !dialog());
  expect(prompt()).toMatch(/^帮我更新专家「发版文案」（expert_id: own）。/);
  expect(prompt()).not.toContain('参考这些专家');
  await click(host.querySelector('[data-testid=expert-forge-page] button'));
  expect(cards()).toEqual(['reviewer', 'own']);
  expect(dialog()).toBeNull();
});
