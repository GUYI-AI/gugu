// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followRendererSession, queryClient } from '@/lib/replica';
import { setLocalePreference } from '@/i18n';
import { installIdentityDirectoryBridge, publishIdentityDirectory, type IdentityDirectorySnapshot } from '@/lib/identityDirectoryBridge';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { translateSessionMessage as t } from '@renderer/localization/locale-store';
import { until } from '../../../../../../../../tests/support/awaitCondition';
import { currentAppsLocation } from '@renderer/features/apps/apps-location';
import { PhoneExpertMarket, PhoneExpertShelf } from '@/mobile/market/PhoneExpertMarket';
import { mobileCreationDraftKey } from '@/mobile/agent-watch/create-session-draft';
import { composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { expertChoices } from '@renderer/features/sessions/expert-choice';
import { ExpertMarket } from './expert-market';
import type { MarketExpert } from '@shared/extensions/market-experts';
import type { Forging } from './expert-forge';
import '@renderer/lib/stores/app-state';

const row = (id: string, values: Record<string, unknown>) => ({
  id, profession: 'Role', category: 'engineering', description: `${id} line`, tags: ['a', 'b', 'c'],
  quick_prompts: [`${id} one`, `${id} two`, `${id} three`], summary: null, avatar: null,
  market_id: null, market_version: null, name: id, localized: {}, ...values,
});
/** The account's copy of a market expert, at `version`. */
const copy = (id: string, version = '1.0.0') => row(`copy-${id}`, { name: `${id} ${version}`, market_id: id, market_version: version });
const offer = (id: string, values: Partial<MarketExpert> = {}): MarketExpert => ({
  id, version: '1.0.0', author: '咕咕', category: 'engineering', publishedAt: '2026-12-20T00:00:00.000Z', featured: false, name: id, profession: 'Role',
  description: `${id} line`, tags: ['a', 'b', 'c'], quickPrompts: [`${id} one`, `${id} two`, `${id} three`], summary: `${id} works`, localized: {},
  avatarUrl: `https://site.test/${id}.webp`, whatsNew: null, skills: [], ...values,
});
// Only the database's replies and the download site's are fixtures; the catalog, its search and the page are real.
const db = vi.hoisted(() => ({ experts: [] as unknown[], uses: [] as unknown[], counts: [] as unknown[], body: '', refused: null as null | Record<string, unknown>, calls: [] as [string, Record<string, unknown>][] }));
const site = vi.hoisted(() => ({ experts: [] as unknown[], down: false }));
vi.mock('@/store/auth', async (original) => ({
  ...await original<object>(), useAuth: () => ({ user: { id: 'expert-market-fixture' } }),
}));
vi.mock('@/components/appSlot/hereHost', () => ({ HERE_HOST: 'local' }));
vi.mock('../apps-api', async (original) => ({
  ...await original<object>(),
  appsApiOf: () => ({
    marketExperts: async () => site.down ? { success: false, error: 'unreachable' } : { success: true, data: site.experts },
    marketExpert: async ({ id }: { id: string }) => ({ success: true, data: { ...(site.experts as MarketExpert[]).find((expert) => expert.id === id)!, body: `# ${id}\nbody`, skills: [] } }),
  }),
}));
// The extra shelf an account may have, off unless a test says otherwise.
const extra = vi.hoisted(() => ({ shelf: null as null | object }));
vi.mock('@gugu/edition/renderer', async (original) => {
  const { edition } = await original<{ edition: { shell: object } }>();
  return { edition: { ...edition, shell: { ...edition.shell, useMarketShelf: () => extra.shelf } } };
});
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
    const chain = { not: () => chain, is: () => chain, order: () => chain, eq: () => chain, single: () => chain, abortSignal: () => chain, then: (done: (value: unknown) => unknown) => Promise.resolve(db.refused ? { data: null, error: db.refused } : { data, error: null }).then(done) };
    return chain;
  };
  const identityDb = {
    from: (table: string) => ({ select: (columns: string) => reply(columns === 'body' ? { body: db.body } : table === 'experts' ? db.experts : db.uses) }),
    rpc: async (name: string, args: Record<string, unknown>) => { db.calls.push([name, args]); return { data: null, error: null }; },
  };
  return {
    ...await original<object>(),
    identityDb,
    dataClient: { schema: () => identityDb },
    chatDb: { rpc: async (name: string) => ({ data: name === 'market_install_counts' ? db.counts : [], error: null }) },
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
  db.experts = [];
  site.experts = [
    offer('reviewer', { name: '代码审查专家', category: 'engineering', tags: ['审查', '安全', '重构'] }),
    offer('designer', { name: 'UI 设计师', category: 'product_design', tags: ['设计系统', '组件库', '多端适配'] }),
    offer('tester', { name: '测试工程师', category: 'engineering' }),
  ];
  site.down = false;
  extra.shelf = null;
  db.uses = []; db.counts = []; db.calls = [];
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
  const [forging, setForging] = useState<Forging | null>(null);
  return <ExpertMarket query={query} installedOnly={installedOnly} forging={forging} onForge={setForging}
    onUse={(expert, prompt) => used.push({ expert: expert.id, ...(prompt && { prompt }) })} />;
}
const render = (props: Parameters<typeof Market>[0] = {}) => act(async () => root.render(
  <QueryClientProvider client={queryClient}><SessionLocalizationProvider><Market {...props} /></SessionLocalizationProvider></QueryClientProvider>));
const cards = () => [...host.querySelectorAll('[data-testid^=expert-market-card-]')].map((card) => card.getAttribute('data-testid')!.slice('expert-market-card-'.length));
/** What the market opens an item in, over the page. */
const dialog = () => document.querySelector('[data-testid=market-detail-dialog]');
const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());

it('lists the market\'s experts, the most installed first, under its categories; the account\'s own are under 已安装', async () => {
  db.experts = [row('own', { name: '发版文案' })];
  db.counts = [{ app_id: 'expert:tester', installs: 20 }, { app_id: 'tester', installs: 500 }];
  await render();
  await until('the counts are in', () => cards()[0] === 'tester');
  expect(cards()).toEqual(['tester', 'reviewer', 'designer']);
  await click(host.querySelector('[data-testid=expert-market-chip-product_design]'));
  expect(cards()).toEqual(['designer']);
  await render({ installedOnly: true });
  expect(cards()).toEqual(['own']);
});

it('searches name, profession, category, description, tags and author', async () => {
  await render({ query: '组件库' });
  await until('the search is applied', () => cards().length > 0);
  expect(cards()).toEqual(['designer']);
  await render({ query: '护航' });
  await until('nothing matches', () => !!host.querySelector('[data-testid=expert-market-empty]'));
  expect(host.textContent).toContain(t('expert.tryOther'));
});

it('a market that cannot be read says so and offers a retry; what is installed stays', async () => {
  site.down = true;
  db.experts = [copy('reviewer')];
  await render();
  await until('the failure is shown', () => !!host.querySelector('[role=alert]'));
  await render({ installedOnly: true });
  await until('the copy is listed', () => cards().length > 0);
  expect(cards()).toEqual(['reviewer']);
});

it('a catalog the database refuses says the experts could not be read, not the App market, and offers a retry', async () => {
  db.refused = { message: 'column experts.avatar does not exist', code: '42703', details: null, hint: null };
  await render();
  await until('the failure is shown', () => !!host.querySelector('[role=alert]'));
  expect(host.querySelector('[role=alert]')!.textContent).toContain(t('apps.expertsUnavailable'));
  expect(host.textContent).not.toContain(t('apps.marketUnavailable'));
});

it('a copy stays at its version until 更新 is clicked, which installs the market\'s whole document', async () => {
  db.experts = [copy('reviewer')];
  site.experts = [offer('reviewer', { version: '1.1.0', whatsNew: '也看测试了' })];
  await render({ installedOnly: true });
  await until('the update is announced', () => host.textContent!.includes(t('expert.hasUpdate')));
  expect(db.calls).toEqual([]);
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  expect(dialog()!.querySelector('[data-testid=expert-market-whats-new]')!.textContent).toContain('也看测试了');
  db.experts = [copy('reviewer', '1.1.0')];
  await click(dialog()!.querySelector('[data-testid=expert-market-update]'));
  await until('the update is gone', () => !dialog()!.querySelector('[data-testid=expert-market-update]'));
  expect(db.calls).toMatchObject([['install_market_expert', { p_market_id: 'reviewer', p_version: '1.1.0', p_expert: { body: '# reviewer\nbody', avatar: 'https://site.test/reviewer.webp' } }]]);
});

it('an expert the market took down stays installed and says so', async () => {
  db.experts = [copy('retired')];
  await render({ installedOnly: true });
  await until('the copy is listed', () => cards().length > 0);
  expect(host.textContent).toContain(t('expert.gone'));
  await render();
  expect(cards()).toEqual(['reviewer', 'designer', 'tester']);
});

it('移除 asks, then takes it out of the list; one not installed has nothing to remove', async () => {
  db.experts = [copy('reviewer')];
  await render();
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-card-tester]'));
  expect(dialog()!.querySelector('[data-testid=market-detail-more]')).toBeNull();
  await click(dialog()!.querySelector('[data-testid=page-modal-close]'));
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  await click(dialog()!.querySelector('[data-testid=market-detail-more]'));
  await until('its menu is open', () => !!document.querySelector('[data-testid=market-detail-uninstall]'));
  await click(document.querySelector('[data-testid=market-detail-uninstall]'));
  await until('it asks', () => document.body.textContent!.includes(t('expert.removeInstalled')));
  expect(db.calls).toEqual([]);
  db.experts = [];
  await click([...document.querySelectorAll('button')].filter((button) => button.textContent === t('expert.remove')).at(-1));
  await until('the dialog is closed', () => !dialog());
  expect(db.calls).toEqual([['remove_expert', { p_expert_id: 'copy-reviewer' }]]);
});

it('全文 shows the market\'s text word for word, read only when asked', async () => {
  await render();
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  expect(dialog()!.querySelector('[data-testid=expert-market-text]')).toBeNull();
  await click(dialog()!.querySelector('[data-testid=expert-market-full-text]'));
  await until('the text is read', () => !!dialog()!.querySelector('[data-testid=expert-market-text]'));
  expect(dialog()!.querySelector('[data-testid=expert-market-text]')!.textContent).toBe('# reviewer\nbody');
});

it('全文 of an installed one is the installed version\'s, until the update is taken', async () => {
  db.experts = [copy('reviewer')];
  db.body = '# reviewer as installed';
  site.experts = [offer('reviewer', { version: '1.1.0' })];
  await render();
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  await click(dialog()!.querySelector('[data-testid=expert-market-full-text]'));
  const text = () => dialog()!.querySelector('[data-testid=expert-market-text]')?.textContent;
  await until('the text is read', () => text() !== undefined);
  expect(text()).toBe('# reviewer as installed');
  db.experts = [copy('reviewer', '1.1.0')];
  db.body = '# reviewer\nbody';
  await click(dialog()!.querySelector('[data-testid=expert-market-update]'));
  await until('the new text is read', () => text() === '# reviewer\nbody');
});

it('上架 copies a prompt naming the account\'s own expert; the market\'s have no such button', async () => {
  clipboard.write.mockClear();
  db.experts = [row('own', { name: '发版文案' }), copy('reviewer')];
  await render({ installedOnly: true });
  await until('the installed ones are listed', () => cards().length === 2);
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  expect(dialog()!.querySelector('[data-testid=expert-market-publish]')).toBeNull();
  await click(dialog()!.querySelector('[data-testid=page-modal-close]'));
  await click(host.querySelector('[data-testid=expert-market-card-own]'));
  await click(dialog()!.querySelector('[data-testid=expert-market-publish]'));
  expect(clipboard.write).toHaveBeenCalledWith(t('expert.publishPrompt', { name: '发版文案', id: 'own' }));
  expect(dialog()!.textContent).toContain(t('expert.publishNext'));
});

it('installed with nothing installed and nothing searched says so in one line, without the search hint', async () => {
  await render({ installedOnly: true });
  await until('the empty installed list is shown', () => !!host.querySelector('[data-testid=expert-market-empty]'));
  expect(host.querySelector('[data-testid=expert-market-empty]')!.textContent).toBe(t('expert.noneInstalled'));
  expect(host.textContent).not.toContain(t('expert.tryOther'));
});

it('installs from phone details, then takes a quick prompt from the account to the phone draft', async () => {
  const key = mobileCreationDraftKey('expert-market-fixture');
  const start = vi.fn();
  const phone = (installedOnly: boolean) => act(async () => root.render(
    <QueryClientProvider client={queryClient}><SessionLocalizationProvider>
      <PhoneExpertMarket installedOnly={installedOnly} onCreateAgent={start} />
    </SessionLocalizationProvider></QueryClientProvider>));
  const reviewer = () => host.querySelector('[data-testid=phone-expert-reviewer] button');
  await phone(false);
  await until('phone market', () => !!reviewer());
  await click(reviewer());
  db.experts = [copy('reviewer')];
  await click(dialog()!.querySelector('[data-testid=expert-market-install]'));
  await until('account updated', () => !dialog()!.querySelector('[data-testid=expert-market-install]'));
  expect(db.calls).toMatchObject([['install_market_expert', { p_market_id: 'reviewer' }]]);
  expect(start).not.toHaveBeenCalled();
  await phone(true);
  expect(host.querySelector('[data-testid=phone-expert-designer]')).toBeNull();
  await click(reviewer());
  composerDrafts.set(key, 'My draft');
  try {
    await click([...dialog()!.querySelectorAll('button')].find((button) => button.textContent === 'reviewer two'));
    expect(start).toHaveBeenCalledOnce();
    expect(expertChoices.get(key)?.id).toBe('copy-reviewer');
    expect(composerDrafts.get(key)).toBe('My draft\nreviewer two');
    expect(db.calls).toHaveLength(1);
  } finally {
    expertChoices.set(key, null);
    composerDrafts.set(key, '');
  }
});

it('hands a market prompt to the open phone draft without replacing the standalone choice', async () => {
  const key = mobileCreationDraftKey('expert-market-fixture');
  const take = vi.fn();
  await act(async () => root.render(
    <QueryClientProvider client={queryClient}><SessionLocalizationProvider>
      <PhoneExpertShelf installedOnly={false} onUse={take} />
    </SessionLocalizationProvider></QueryClientProvider>));
  const reviewer = () => host.querySelector('[data-testid=phone-expert-reviewer] button');
  await until('phone market', () => !!reviewer());
  await click(reviewer());
  await click([...dialog()!.querySelectorAll('button')].find((button) => button.textContent === 'reviewer two'));
  expect(take).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ marketId: 'reviewer' }), 'reviewer two');
  expect(expertChoices.get(key)).toBeNull();
});

it('a card opens in a dialog; its button and its quick prompts use it', async () => {
  await render();
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-card-reviewer]'));
  const page = dialog()!;
  expect(page.textContent).toContain('reviewer works');
  await click([...page.querySelectorAll('button')].find((button) => button.textContent === 'reviewer two'));
  await click(page.querySelector('[data-testid=expert-market-use]'));
  expect(used).toEqual([{ expert: 'market:reviewer', prompt: 'reviewer two' }, { expert: 'market:reviewer' }]);
});

it('reads a market expert in the UI language where it has that language, and finds it by those words', async () => {
  site.experts = [
    offer('designer', { author: 'Gugu', name: 'UI 设计师', profession: '界面设计', category: 'product_design', tags: ['设计系统', '组件库', '多端适配'], localized: { 'en-US': {
      name: 'UI Designer', profession: 'Interface design', description: 'High-fidelity mocks', tags: ['Design systems', 'Component libraries', 'Responsive layout'],
      quickPrompts: ['Draw three screens', 'Set button rules', 'Lay it out on a phone'], summary: 'Asks who it is for first.',
    } } }),
  ];
  db.experts = [row('mine', { name: '我的周报助手' }), copy('designer')];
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
  await render({ installedOnly: true });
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
  await click(material('expert:market:reviewer'));
  await type(host.querySelector('[data-testid=expert-forge-goal]')!, '写更新公告');
  expect(prompt()).toBe(`帮我做一个新专家。

用来：写更新公告

参考这些专家：
- 代码审查专家（expert_id: market:reviewer）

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
  await click(material('expert:market:reviewer'));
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
    await click(material('expert:market:reviewer'));
    await click(material('expert:market:designer'));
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
  expect(material('expert:market:reviewer')).not.toBeNull();
});

it('one of the account\'s own experts is updated; a market expert is a reference', async () => {
  setLocalePreference('zh-CN');
  db.experts = [row('own', { name: '发版文案' }), copy('reviewer')];
  await render({ installedOnly: true });
  await until('the experts are listed', () => cards().length > 0);
  await click(host.querySelector('[data-testid=expert-market-card-own]'));
  const forgeWith = () => document.querySelector('[data-testid=expert-market-forge-with]')!;
  expect(forgeWith().textContent).toBe(t('forge.update'));
  await click(forgeWith());
  await until('the dialog is closed', () => !dialog());
  expect(prompt()).toMatch(/^帮我更新专家「发版文案」（expert_id: own）。/);
  expect(prompt()).not.toContain('参考这些专家');
  const back = host.querySelector('[data-testid=expert-forge-back]')!;
  expect(back.textContent).toBe('返回专家列表');
  expect(back.closest('[data-testid=expert-forge-page]')).toBeNull();
  await click(back);
  expect(cards()).toEqual(['own', 'reviewer']);
  expect(dialog()).toBeNull();
});

it('offers no install from the market to an account that installs from its own shelf only, and keeps what that shelf fixed', async () => {
  extra.shelf = {
    label: 'Shelf', preinstall: [], only: { label: 'Shelf only', allows: () => false },
    mark: ({ id }: { id: string }) => id.startsWith('org-') ? { label: 'Shelf', fixed: id === 'org-fixed' } : null,
  };
  db.experts = [copy('org-fixed'), copy('org-own')];
  await render();
  await until('the market is listed', () => cards().length === 3);
  await click(host.querySelector('[data-testid=expert-market-card-tester]'));
  await until('its page is open', () => !!dialog());
  expect(dialog()!.textContent).toContain('Shelf only');
  expect(document.querySelector('[data-testid=expert-market-install]')).toBeNull();
  await render({ installedOnly: true });
  expect(cards()).toEqual(['org-fixed', 'org-own']);
  expect(host.textContent).toContain('Shelf');
  const removable = async (id: string) => {
    await click(host.querySelector(`[data-testid=expert-market-card-${id}]`));
    await until('its page is open', () => !!dialog()?.textContent?.includes(`${id} 1.0.0`));
    return !!dialog()!.querySelector('[data-testid=market-detail-more]');
  };
  expect(await removable('org-fixed')).toBe(false);
  expect(await removable('org-own')).toBe(true);
});
