import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components';
import { ThemeProvider } from '@gugu/session-ui/react/primitives';
import { customModelOptionId, type CustomModelConnection } from '@gugu/session-core/models/custom-model';
import { withoutSignedOutSubscriptions } from '@renderer/lib/stores/harness-auth-expiry';
import { harnessCatalogToOptions } from '@renderer/features/sessions/session-config/harness-model-field';
import { assembleComposerModelOptions } from '@renderer/features/sessions/session-config/use-composer-model-options';
import { sessionModelView } from '@/components/session-watch/session-model-menu';
import { useContextThresholds } from '@renderer/features/sessions/session-config/use-context-thresholds';
import { enUSMessages } from '@renderer/localization/messages';
import { Tooltip } from '@/components/ui/Tooltip';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';

const FIRST = 'personal';
const SECOND = 'work';
const MODEL = 'gpt-6-luna';
const API: CustomModelConnection = {
  id: '389b8709-e2a3-4c0a-a57d-880d35a53126',
  name: 'Sub2API',
  keySaved: true,
  preset: null,
  credentialRef: 'fixture',
  managedNativeHarnesses: ['codex'],
  endpoints: [{ protocol: 'openai-responses', baseUrl: 'http://127.0.0.1:4400/v1' }],
  models: [{ id: MODEL, label: 'GPT-6 Luna' }],
};
const MODEL_MENU = '[data-slot="combobox-content"]';

it.each(['light', 'dark'] as const)('lists Gugu, subscription and API models in one flat list in %s', async theme => {
  const current = MODEL;
  const other = 'gpt-6-sol';
  const apiId = customModelOptionId({ connectionId: API.id, modelId: MODEL });
  const harness = harnessCatalogToOptions({
    kind: 'ready', models: [{ id: 'default-codex', name: 'Bundled Codex' }], selected: null, efforts: [], selectedEffort: null,
    // The host offers only the subscription in effect (one at a time).
    subscriptionGroups: [
      { connectionId: FIRST, name: 'Codex 1', current: true, plan: 'ChatGPT Plus', models: [{ id: MODEL, name: 'GPT-6 Luna' }, { id: 'gpt-6-sol', name: 'GPT-6 Sol' }] },
    ],
  });
  const platformModels = [
    { id: MODEL, displayName: 'Luna', creditMultiplier: 2, contextWindow: null, requiresMembership: false, hidden: false },
    { id: 'gpt-6-sol', displayName: 'Sol', creditMultiplier: 0.5, contextWindow: null, requiresMembership: false, hidden: false },
  ];
  const options = assembleComposerModelOptions(harness, platformModels, 'Codex', undefined, undefined, undefined, {
    connections: [API], agent: { id: 'codex', name: 'Codex', capabilities: { modelProtocols: ['openai-responses'] } },
  });
  const skin = theme === 'light' ? 'emlight' : 'emdark';
  const html = document.documentElement;
  const previousTheme = html.getAttribute('data-theme');
  html.dataset.theme = theme;
  document.body.classList.add(skin, 'gugu-skin');
  const container = document.body.appendChild(document.createElement('div'));
  container.style.cssText = 'width: 42rem; max-width: 94vw; margin: 28rem auto 0';
  const root = createRoot(container);
  const selectModel = vi.fn();
  try {
    await page.viewport(1050, 680);
    flushSync(() => root.render(
      <SessionLocalizationProvider>
        <ThemeProvider theme={theme}>
          <ChatComposer modelOptions={options} selectedModel={current} onModelChange={selectModel}
            onManageModels={() => {}} onSubmit={() => {}} onStop={() => {}} />
        </ThemeProvider>
      </SessionLocalizationProvider>,
    ));
    await page.getByTestId('composer-model-trigger').click();
    // The panel mounts after the click's frame: wait for it, ❌ read it at once.
    await expect.poll(() => document.querySelector(MODEL_MENU)).not.toBeNull();
    const panel = document.querySelector<HTMLElement>(MODEL_MENU)!;
    const row = (id: string) => panel.querySelector<HTMLElement>(`[data-model-option-id="${id}"]`)!;
    await expect.element(page.elementLocator(row(apiId))).toBeVisible();
    // owner 11-25 (confirmed): one flat list, no headings; Gugu models first and untagged, then the person's own.
    expect(panel.querySelectorAll('[data-slot="combobox-group"]')).toHaveLength(0);
    const rows = [...panel.querySelectorAll<HTMLElement>('[data-model-option-id]')];
    const tag = (element: HTMLElement) => element.querySelector('[data-slot="composer-model-tag"]')?.textContent ?? null;
    expect(rows.map(element => [element.dataset.modelOptionId, tag(element)])).toEqual([
      [`platform:${MODEL}`, null], ['platform:gpt-6-sol', null],
      [current, 'ChatGPT Plus'], [other, 'ChatGPT Plus'],
      [apiId, 'Sub2API'],
    ]);
    // The selected row is marked by its trailing check, as every menu's chosen row (UI-154): the same weight as the others.
    const tagWeight = (id: string) => getComputedStyle(row(id).querySelector('[data-slot="composer-model-tag"]')!).fontWeight;
    expect(getComputedStyle(row(current)).fontWeight).toBe(getComputedStyle(row(other)).fontWeight);
    expect([tagWeight(current), tagWeight(other)]).toEqual(['400', '400']);
    expect(row(current).querySelector('[data-slot="composer-model-check"] svg')).not.toBeNull();
    expect(row(other).querySelector('[data-slot="composer-model-check"] svg')).toBeNull();
    await expect.poll(() => panel.getAnimations().every(animation => animation.playState === 'finished')).toBe(true);
    const sourceTag = (id: string) => row(id).querySelector<HTMLElement>('[data-slot="composer-model-tag"]')!;
    const rate = row(`platform:${MODEL}`).querySelector<HTMLElement>('[data-slot="composer-model-rate"]')!;
    const sourceTags = [sourceTag(current), sourceTag(other), sourceTag(apiId)];
    const right = rate.getBoundingClientRect().right;
    const measured = sourceTags.map(el => el.getBoundingClientRect().right);
    const fill = getComputedStyle(sourceTags[0]!).backgroundColor;
    if (import.meta.env.VITE_CAPTURE_SUBSCRIPTION_MODEL_MENU === '1') {
      await page.screenshot({ element: panel, animations: 'disabled', path: `__screenshots__/codex-subscription-model-menu-${theme}.png` });
    }
    expect.soft(measured.every(x => Math.abs(x - right) < 1), `Source tags right=${measured.join(', ')}; rate right=${right}`).toBe(true);
    expect.soft(getComputedStyle(sourceTags[0]!).fontSize).toBe(getComputedStyle(rate).fontSize);
    if (theme === 'dark') {
      const context = document.createElement('canvas').getContext('2d')!;
      context.fillStyle = fill;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
      expect.soft(alpha, `Dark source tag fill: ${fill}`).toBe(255);
      expect.soft(Math.max(red!, green!, blue!), `Dark source tag fill: ${fill}`).toBeLessThan(128);
    }
    await page.elementLocator(row(other)).click();
    expect(selectModel.mock.calls[0]?.[0]).toBe(other);
  } finally {
    root.unmount();
    container.remove();
    document.body.classList.remove(skin, 'gugu-skin');
    if (previousTheme === null) html.removeAttribute('data-theme');
    else html.setAttribute('data-theme', previousTheme);
  }
});

it('hides native rows before custom settings load and removes only the signed-out account from the cached menu', () => {
  const catalog = {
    kind: 'ready' as const, models: [{ id: 'default-codex', name: 'Bundled Codex' }],
    selected: null, efforts: [], selectedEffort: null,
    subscriptionGroups: [
      { connectionId: FIRST, name: 'Personal', current: false, models: [{ id: MODEL, name: 'Luna' }] },
      { connectionId: SECOND, name: 'Work', current: true, plan: 'ChatGPT Business', models: [{ id: MODEL, name: 'Luna' }] },
    ],
  };
  const cached = withoutSignedOutSubscriptions(catalog, {
    [FIRST]: { status: { kind: 'unauthenticated', reason: 'expired' }, login: null },
  });
  const options = assembleComposerModelOptions(harnessCatalogToOptions(cached), [], 'Codex', undefined, undefined, undefined, {
    connections: [], agent: undefined, providerId: 'codex',
  });
  const work = MODEL;
  expect(Object.keys(options ?? {})).toEqual([work]);
  expect(options?.[work].tag).toBe('ChatGPT Business');
  const raw = harnessCatalogToOptions({ ...catalog, subscriptionGroups: [] });
  expect(assembleComposerModelOptions(raw, [], 'Codex', undefined, undefined, undefined, {
    connections: [], agent: undefined, providerId: 'codex',
  })).toBeNull();
});

it('uses the current account model and selection check for its canonical Codex model', async () => {
  const model = { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' };
  const currentChoice = model.id;
  const view = sessionModelView({
    providerId: 'codex', agentName: 'Codex', platformModels: [],
    ownAuth: { status: { kind: 'authenticated', credentialKind: 'subscription' }, login: null },
    conversationSelection: null,
    ownCatalog: { kind: 'ready', models: [model], selected: model.id, efforts: [], selectedEffort: null,
      subscriptionGroups: [{ connectionId: SECOND, name: 'Codex 2', current: true, plan: 'ChatGPT Business', models: [model] }] },
  }, { selected: model.id, available: [model] });
  const container = document.body.appendChild(document.createElement('div'));
  container.style.cssText = 'width: 42rem; margin: 22rem auto 0';
  const root = createRoot(container);
  try {
    flushSync(() => root.render(
      <SessionLocalizationProvider>
        <ThemeProvider theme="light">
          <ChatComposer modelOptions={Object.fromEntries(view.groups.flatMap(group => group.items.map(item => [item.id, item])))}
            selectedModel={view.selectedId} onModelChange={() => {}} onSubmit={() => {}} onStop={() => {}} />
        </ThemeProvider>
      </SessionLocalizationProvider>,
    ));
    const trigger = page.getByTestId('composer-model-trigger');
    await expect.element(trigger).toBeVisible();
    expect(trigger.element().textContent).toContain(model.name);
    await trigger.click();
    const row = () => document.querySelector<HTMLElement>(`[data-model-option-id="${currentChoice}"]`);
    await expect.poll(() => row()?.querySelector('[data-slot="composer-model-check"] svg') ?? null).not.toBeNull();
    await expect.element(page.elementLocator(row()!)).toBeVisible();
    if (import.meta.env.VITE_CAPTURE_SUBSCRIPTION_MODEL_MENU === '1') {
      await page.screenshot({ path: '__screenshots__/codex-current-subscription-after-switch.png' });
    }
  } finally {
    root.unmount();
    container.remove();
  }
});

it('shows the current Codex subscription name, check and Fast for a bare session selection', async () => {
  const id = 'gpt-6.2-sol';
  const model = { id, name: 'GPT-6.2-Sol', description: 'Native Sol' };
  const state = {
    kind: 'ready' as const, models: [], selected: id, efforts: [], selectedEffort: null,
    subscriptionGroups: [
      { connectionId: FIRST, name: 'Personal', current: true, plan: 'ChatGPT Pro 200', models: [model] },
      { connectionId: SECOND, name: 'Work', current: false, plan: 'ChatGPT Plus', models: [model] },
    ],
  };
  const options = assembleComposerModelOptions(harnessCatalogToOptions(state), [], 'Codex', undefined, undefined, undefined, {
    agent: undefined, providerId: 'codex', currentOptionId: id,
  });
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'width:700px;position:absolute;left:100px;bottom:24px';
  const root = createRoot(host);
  const select = vi.fn();
  const selectWindow = vi.fn().mockResolvedValue(undefined);
  function Fixture() {
    const contextThresholds = useContextThresholds('codex', undefined, undefined, selectWindow);
    return <Tooltip.Provider><MessageProvider locale="en-US" translate={key => (enUSMessages as Record<string, string>)[key] ?? key}>
      <ChatComposer modelOptions={options} selectedModel={id} onModelChange={select}
        effortOptions={{ high: { name: 'High' } }} selectedEffort="high" onEffortChange={() => {}}
        fastMode={false} onFastModeChange={() => {}} contextThresholds={contextThresholds}
        onSubmit={() => {}} onStop={() => {}} />
    </MessageProvider></Tooltip.Provider>;
  }
  try {
    await page.viewport(1100, 800);
    flushSync(() => root.render(<ThemeProvider theme="light"><Fixture /></ThemeProvider>));
    await expect.element(page.getByTestId('composer-model-trigger')).toHaveTextContent(model.name);
    await page.getByTestId('composer-model-trigger').click();
    const row = '[data-model-option-id="' + id + '"]';
    await expect.poll(() => document.querySelector(row + ' [data-slot="composer-model-check"] svg')).not.toBeNull();
    expect(document.querySelectorAll('[data-model-option-id] [data-slot="composer-model-check"] svg')).toHaveLength(1);
    expect(Object.keys(options ?? {})).toEqual([id]);
    await page.elementLocator(document.querySelector(row)!).hover();
    await expect.poll(() => !!document.querySelector('[data-fast-mode-toggle]')).toBe(true);
    await page.elementLocator(document.querySelector(row)!).click();
    expect(select.mock.calls).toEqual([[id]]);
    await page.getByTestId('composer-model-trigger').click();
    await expect.poll(() => document.querySelector(row)).not.toBeNull();
    await page.elementLocator(document.querySelector(row)!).hover();
    await page.getByRole('button', { name: 'Context window', exact: true }).click();
    await page.getByRole('textbox', { name: 'Enter a context window' }).fill('300k');
    await userEvent.keyboard('{Enter}');
    expect(selectWindow).toHaveBeenCalledExactlyOnceWith({ model: id, window: 300_000 }, undefined);
  } finally {
    root.unmount();
    host.remove();
  }
});
