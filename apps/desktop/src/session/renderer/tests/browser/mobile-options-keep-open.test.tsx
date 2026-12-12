/**
 * owner 10-07:「新建 task 选属性的时候,比如换一个模型或者换一个 thinking level,我发现只要一选,整个……pop-up menu
 * 就直接没了。这是不对的,应该是我调完一个设置后还可以继续调另一个」。新建页的选项胶囊:
 *   · 在下钻页选 → 回顶层,抽屉还在,摘要行上是刚改的值,接着点下一项;
 *   · 在顶层选 → 留在顶层、勾移过去;
 *   · 关只靠 ✕。
 * 手机视口、真 Chromium、真组件。
 */
import { createRoot, type Root } from 'react-dom/client';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { CreateOptionsPill, ModelChoices } from '@/components/session-watch/CreateOptionsPill';
import { setLocalePreference } from '@/i18n';
import { installTextScale } from '@/mobile/textScale';
import type { CreateSelection } from '@/components/session-watch/create-session-form';
import { subscriptionModelOptionId } from '@gugu/session-core/models/custom-model';
import '@/i18n';
import '@/styles/tokens.css';
import '@/components/session-watch/agent-watch.css';

let root: Root | null = null;
beforeEach(() => page.viewport(412, 842));
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.replaceChildren();
});
const mount = (node: ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(node);
};
const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const click = async (selector: string) => {
  await until(`${selector} is on screen`, () => q(selector) != null);
  await userEvent.click(q(selector)!);
};

const OPTIONS = {
  projects: [{ id: 'p1', name: 'project-1', path: '/Users/owner/Codebase/project-1' }, { id: 'p2', name: 'project-2', path: '/Users/owner/Codebase/project-2' }],
  harnesses: [
    { id: 'codex', name: 'Codex', status: 'available', sessionViews: ['general', 'code'], permissionModes: ['plan', 'read-only', 'edit', 'full-access'], watchable: true },
    { id: 'claude', name: 'Claude', status: 'available', sessionViews: ['general'], permissionModes: [], watchable: true },
  ],
  lastUsed: null,
} as unknown as Parameters<typeof CreateOptionsPill>[0]['options'];
// #4561: Codex offers its directory only through the subscription in effect (rows carry its plan), never as bare native rows.
const m2 = subscriptionModelOptionId('personal', 'm2');
const MODELS = {
  harness: 'codex', transport: 'acp', selected: null, selectedEffort: null, harnessState: 'ready', harnessReason: null, guguReason: null,
  models: [
    { id: subscriptionModelOptionId('personal', 'm1'), name: 'Model 1', description: 'ChatGPT Plus', source: 'harness' },
    { id: m2, name: 'Model 2', description: 'ChatGPT Plus', source: 'harness' },
  ],
  efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
} as unknown as Parameters<typeof CreateOptionsPill>[0]['models'];

/** 新建页那一层:选择留在页面状态里,胶囊只回报。 */
function CreatePage() {
  const [selection, setSelection] = useState<CreateSelection>({ harness: 'codex', model: null, permissionMode: null, effort: null });
  return <CreateOptionsPill options={OPTIONS} selection={selection} onChange={setSelection} busy={false} models={MODELS} modelsState="ready" />;
}

it('create options: picking a model, then a thinking level keeps the sheet open; the summary shows each new value', async () => {
  mount(<CreatePage />);
  await click('[data-testid="agent-watch-create-options-open"]');
  const sheet = '[data-testid="agent-watch-create-options"]';
  const atRoot = () => q(`${sheet} .gg-aw-summary-group`) != null;
  const summary = (dimension: string) => q(`${sheet} [data-testid="agent-watch-create-options-drill"][data-dimension="${dimension}"] .gg-aw-summary-value`)?.textContent;
  await until('the sheet opens on the root page', atRoot);
  const defaultModel = summary('model');

  await click(`${sheet} [data-testid="agent-watch-create-options-drill"][data-dimension="model"]`);
  await until('the model page', () => q(`${sheet} [data-dimension="model"][role="radiogroup"]`) != null && !atRoot());
  await click(`${sheet} [data-testid="agent-watch-create-choice"][data-dimension="model"][data-option-id="${m2}"]`);
  await until('back on the root page after picking a model', atRoot);
  expect(q(sheet), 'the sheet is still open').toBeTruthy();
  expect(summary('model')).toBe('Model 2');

  await click(`${sheet} [data-testid="agent-watch-create-options-drill"][data-dimension="effort"]`);
  await until('the effort page', () => !atRoot());
  await click(`${sheet} [data-testid="agent-watch-create-choice"][data-dimension="effort"][data-option-id="high"]`);
  await until('back on the root page after picking a thinking level', atRoot);
  expect(q(sheet), 'the sheet is still open').toBeTruthy();
  expect(summary('effort')).toBe('High');
  expect(summary('model'), 'the model picked before is kept').toBe('Model 2');

  // 换 harness 会把模型、推理档重置成那一家的:回顶层后摘要读到的是重置后的值。
  await click(`${sheet} [data-testid="agent-watch-create-options-drill"][data-dimension="harness"]`);
  await click(`${sheet} [data-testid="agent-watch-create-choice"][data-dimension="harness"][data-option-id="claude"]`);
  await until('back on the root page after switching harness', atRoot);
  expect(summary('harness')).toBe('Claude');
  expect(summary('model'), 'the model went back to the default with the harness').toBe(defaultModel);

  await click('[data-testid="agent-watch-create-options-nav"]');
  await until('✕ closes the sheet', () => q(sheet) == null);
});


it('localizes the phone model list while preserving the native selection ID', async () => {
  setLocalePreference('zh-CN');
  try {
    const onPick = vi.fn();
    const models = {
      ...MODELS!,
      // Claude Code's own directory: the host reports these rows for the claude harness, not codex.
      harness: 'claude',
      models: [
        { id: 'default', name: 'Default (recommended)', source: 'harness', description: 'Sonnet 5.5' },
        { id: 'haiku', name: 'Haiku 5.5', source: 'harness', description: 'Fastest for quick answers' },
        { id: 'new-model', name: 'New model', source: 'harness', description: 'Description from the host' },
      ],
    } satisfies NonNullable<typeof MODELS>;
    mount(<ModelChoices models={models} state="ready" harnessName="Claude Code"
      selection={{ harness: 'claude', model: 'default', permissionMode: null, effort: null }}
      onPick={onPick} onLeave={() => {}} />);
    // owner 11-25: no 「默认」 placeholder — the default row is named after the model it runs (and keeps the native ID).
    await expect.element(page.getByRole('radio', { name: /^Sonnet 5\.5/ })).toHaveAttribute('aria-checked', 'true');
    expect([...document.querySelectorAll('[role="radio"]')].map((radio) => radio.textContent ?? '').join(' | ')).not.toMatch(/默认|Default/);
    await expect.element(page.getByRole('radio', { name: /^New model\b/ })).toBeVisible();
    await page.getByRole('radio', { name: /^Haiku 5\.5/ }).click();
    expect(onPick).toHaveBeenCalledExactlyOnceWith('haiku');
  } finally {
    setLocalePreference('system');
  }
});

it('keeps the phone model list flat, right-aligns rates, and opens at the checked model', async () => {
  await page.viewport(375, 700);
  const selected = 'platform:model-17';
  const models = {
    ...MODELS!,
    models: Array.from({ length: 18 }, (_, i) => ({
      id: `platform:model-${i}`, name: `Example model ${i}`, source: 'gugu' as const, credit_multiplier: i % 2 ? 0.5 : 12.05,
    })),
  };
  mount(<div style={{ maxHeight: 250, overflow: 'auto' }} data-testid="model-list-scroll">
    <ModelChoices models={models} state="ready" harnessName="Codex"
      selection={{ harness: 'codex', model: selected, permissionMode: null, effort: null }} onPick={() => {}} onLeave={() => {}} />
  </div>);
  const checked = `[role="radio"][data-option-id="${selected}"]`;
  await expect.element(page.getByRole('radio', { name: /Example model 17/ })).toHaveAttribute('aria-checked', 'true');
  expect(q('.gg-aw-choice-section-title')).toBeNull();
  await until('the selected model scrolls into view', () => {
    const row = q(checked)!.getBoundingClientRect();
    const clip = q('[data-testid="model-list-scroll"]')!.getBoundingClientRect();
    return row.top >= clip.top && row.bottom <= clip.bottom;
  });
  const before = q('[role="radio"][data-option-id="platform:model-16"] .gg-phone-composer-choice-rate')!;
  const after = q(`${checked} .gg-phone-composer-choice-rate`)!;
  expect(before.textContent).toBe('12.05x');
  expect(after.textContent).toBe('0.50x');
  expect(Math.abs(before.getBoundingClientRect().right - after.getBoundingClientRect().right)).toBeLessThan(1);
});

it('uses the shared model order, one footer divider, and a single text inset', async () => {
  await page.viewport(375, 690)
  const models = { ...MODELS!, models: [
    ...MODELS!.models,
    { id: 'platform:sol', name: 'GPT-5.6 Sol', source: 'gugu' as const, credit_multiplier: 0.5 },
  ] }
  mount(<ModelChoices models={models} state="ready" harnessName="Codex"
    selection={{ harness: 'codex', model: 'platform:sol', permissionMode: null, effort: null }}
    onPick={() => {}} onLeave={() => {}} />)
  await expect.element(page.getByRole('radio', { name: /GPT-5.6 Sol/ })).toHaveAttribute('aria-checked', 'true')
  const list = q('[role="radiogroup"][data-dimension="model"]')!
  expect([...list.querySelectorAll<HTMLElement>('[role="radio"]')].map(row => row.dataset.optionId))
    .toEqual(['platform:sol', ...MODELS!.models.map(row => row.id)])
  const footer = list.querySelector('[data-testid="agent-watch-model-footer"]')!
  expect([...list.children].filter(row => {
    const { borderTopWidth, borderTopColor } = getComputedStyle(row)
    return parseFloat(borderTopWidth) > 0 && borderTopColor !== 'rgba(0, 0, 0, 0)'
  })).toEqual([footer])
  const textLeft = (element: Element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().left
  }
  const manage = footer.querySelector('[data-testid="agent-watch-model-manage"]')!
  const firstModel = list.querySelector('.gg-phone-composer-choice-name')!
  expect(Math.abs(textLeft(manage) - textLeft(firstModel))).toBeLessThan(1)
})

it('shows source tags at the end of phone model rows, but never on a Gugu model', async () => {
  const own = subscriptionModelOptionId('personal', 'sol')
  mount(<ModelChoices models={null} state="ready" harnessName="Codex"
    sessionOptions={{
      'platform:sol': { name: 'GPT-5.6 Sol', creditRate: '0.50x', tag: 'Do not display' },
      [own]: { name: 'GPT-5.6 Sol', tag: 'ChatGPT Plus' },
      relay: { name: 'Relay Model', tag: 'relay' },
    }}
    selection={{ harness: 'codex', model: 'platform:sol', permissionMode: null, effort: null }}
    onPick={() => {}} onLeave={() => {}} />)
  await expect.element(page.getByRole('radio', { name: /Relay Model/ })).toBeVisible()
  const tag = (id: string) => q(`[data-option-id="${id}"] [data-slot="composer-model-tag"]`)
  expect(tag(own)?.textContent).toBe('ChatGPT Plus')
  expect(tag('relay')?.textContent).toBe('relay')
  expect(tag('platform:sol')).toBeNull()
})

it('Q684: the phone relay tag uses its saved name too', async () => {
  const models = { ...MODELS!, modelProtocols: ['openai-responses' as const],
    customModels: [{
      id: '481825a8-60b9-4c83-8d1b-f104e3db0269', name: 'Team Relay', credentialRef: 'fixture', keySaved: true, preset: null,
      endpoints: [{ protocol: 'openai-responses' as const, baseUrl: 'https://gateway-raw.test/v1' }],
      models: [{ id: 'relay-model', label: 'Relay Model' }],
    }],
  };
  mount(<ModelChoices models={models} state="ready" harnessName="Codex"
    selection={{ harness: 'codex', model: null, permissionMode: null, effort: null }} onPick={() => {}} onLeave={() => {}} />);
  await expect.element(page.getByRole('radio', { name: /Relay Model/ })).toBeVisible();
  expect(q('[data-option-id$=":relay-model"] [data-slot="composer-model-tag"]')?.textContent).toBe('Team Relay');
});

it('Q684: large phone text preserves both labels, then clips the source before the name', async () => {
  setLocalePreference('en-US');
  const oldScale = window.__guguFontScale, oldStyle = document.documentElement.getAttribute('style');
  try {
    window.__guguFontScale = 1.25;
    installTextScale();
    await page.viewport(375, 690);
    mount(<ModelChoices models={null} state="ready" harnessName="Codex" sessionOptions={{
      account: { name: 'GPT-5.6 Sol', tag: 'ChatGPT Plus', description: 'For complex work' },
      relay: { name: 'Relay Model', tag: 'Team Relay' },
      long: { name: 'Relay Model', tag: 'Team Relay for the production worker fleet' },
      longest: { name: 'Relay Model for a longer worker fleet', tag: 'Team Relay for the production worker fleet' },
    }} selection={{ harness: 'codex', model: 'account', permissionMode: null, effort: null }} onPick={() => {}} onLeave={() => {}} />);
    await expect.element(page.getByRole('radio', { name: /GPT-5.6 Sol/ })).toBeVisible();
    await document.fonts.ready;
    const row = (id: string) => q(`[data-option-id="${id}"]`)!;
    const name = (id: string) => row(id).querySelector('.gg-phone-composer-choice-name')!;
    const tag = (id: string) => row(id).querySelector('[data-slot="composer-model-tag"]')!;
    const fits = (e: Element) => e.scrollWidth <= e.clientWidth + 1;
    expect(row('account').textContent).not.toContain('For complex work');
    expect(fits(name('account'))).toBe(true);
    expect(fits(tag('account'))).toBe(true);
    expect(fits(name('relay'))).toBe(true);
    expect(fits(name('long'))).toBe(true);
    expect(fits(tag('long'))).toBe(false);
    await page.viewport(240, 690);
    expect(fits(name('longest'))).toBe(false);
    expect(fits(tag('longest'))).toBe(false);
    const minimum = document.createElement('span');
    minimum.style.cssText = 'display:inline-block; inline-size:4ch; position:absolute';
    tag('longest').appendChild(minimum);
    expect(tag('longest').clientWidth).toBeGreaterThanOrEqual(Math.floor(minimum.getBoundingClientRect().width));
    minimum.remove();
  } finally {
    window.__guguFontScale = oldScale;
    if (oldStyle === null) document.documentElement.removeAttribute('style');
    else document.documentElement.setAttribute('style', oldStyle);
    setLocalePreference('system');
  }
});
