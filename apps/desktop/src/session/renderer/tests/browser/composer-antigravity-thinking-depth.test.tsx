import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { i18n } from '@/i18n';
import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { ChatComposer } from '@gugu/session-ui/react/components';
import { ThemeProvider } from '@gugu/session-ui/react/primitives';
import { harnessCatalogToOptions } from '@renderer/features/sessions/session-config/harness-model-field';
import { assembleComposerModelOptions } from '@renderer/features/sessions/session-config/use-composer-model-options';
import { localizeEffortOptions } from '@renderer/features/sessions/session-config/effort-options';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { deriveConfigGroups, withDeclaredEffortCategory } from '../../../../../../../packages/session-core/src/acp/reducer/config-derive';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';

/**
 * agy 1.5's catalog: one model per family plus a separate thinking-depth option (`thinking_level`), filed outside
 * `thought_level`. Shaped from agy 1.5.24's own strings (see `antigravity/index.ts`, `effort.configId`); the real
 * `session/new` JSON has not been read from a signed-in session yet.
 */
const AGY_CONFIG = [
  {
    id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-hydrogen',
    options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }, { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }],
  },
  {
    id: 'thinking_level', name: 'Thinking level', category: 'model_config', type: 'select', currentValue: 'high',
    options: ['low', 'medium', 'high', 'xhigh', 'max'].map(value => ({ value, name: value })),
  },
] as unknown as SessionConfigOption[];
/** What the Antigravity plugin declares as its depth option (`liveSettings.effort.configId`). */
const DECLARED_DEPTH_ID = 'thinking_level';
const MODEL_MENU = '[data-slot="combobox-content"]';
const detail = () => document.querySelector<HTMLElement>('[data-slot="composer-model-detail"]');

it.each(['light', 'dark'] as const)('offers agy 1.5\'s depth option in the Antigravity model\'s thinking submenu in %s', async theme => {
  const previousLanguage = i18n.language;
  await i18n.changeLanguage('zh-CN');
  const groups = deriveConfigGroups(withDeclaredEffortCategory(AGY_CONFIG, DECLARED_DEPTH_ID));
  expect(groups.efforts?.configId).toBe(DECLARED_DEPTH_ID);
  const harness = harnessCatalogToOptions({
    kind: 'ready', models: groups.modelOptions!.available.map(({ id, name }) => ({ id, name })), selected: groups.modelOptions!.selected,
    efforts: groups.efforts!.available.map(({ id, name }) => ({ id, name })), selectedEffort: groups.efforts!.selected,
  });
  const options = assembleComposerModelOptions(harness, [], 'Antigravity')!;
  const efforts = localizeEffortOptions(Object.fromEntries(groups.efforts!.available.map(item => [item.id, { name: item.name, description: item.description }])), translateSessionMessage);
  const selected = Object.keys(options).find(id => id.endsWith('gemini-4-hydrogen'))!;

  const skin = theme === 'light' ? 'emlight' : 'emdark';
  const html = document.documentElement;
  const previousTheme = html.getAttribute('data-theme');
  html.dataset.theme = theme;
  document.body.classList.add(skin, 'gugu-skin');
  const container = document.body.appendChild(document.createElement('div'));
  // Fixed, so nothing scrolls: a scroll (the screenshot's own) closes the menu.
  container.style.cssText = 'position: fixed; left: 32px; bottom: 24px; width: 36rem';
  const root = createRoot(container);
  try {
    await page.viewport(1100, 720);
    flushSync(() => root.render(
      <SessionLocalizationProvider>
        <ThemeProvider theme={theme}>
          <ChatComposer modelOptions={options} selectedModel={selected} onModelChange={() => {}}
            effortOptions={efforts ?? undefined} selectedEffort={groups.efforts!.selected ?? undefined} onEffortChange={() => {}}
            onSubmit={() => {}} onStop={() => {}} />
        </ThemeProvider>
      </SessionLocalizationProvider>,
    ));
    await page.getByTestId('composer-model-trigger').click();
    await until('model panel lists options', () => (document.querySelector(MODEL_MENU)?.querySelectorAll('[role="option"]').length ?? 0) > 0);
    const panel = document.querySelector<HTMLElement>(MODEL_MENU)!;
    await until('model panel entry animation finishes', () => panel.getAnimations().every(animation => animation.playState === 'finished'));
    const row = panel.querySelector<HTMLElement>(`[data-model-option-id="${selected}"]`)!;
    expect(row.textContent).toContain('Gemini 4 Hydrogen');
    // The Antigravity model's detail, then its depth submenu: every level agy offers, in the product's words.
    await page.elementLocator(row).hover();
    await until('detail card opens', () => detail()?.textContent?.includes('Gemini 4 Hydrogen') === true);
    const thinking = detail()!.querySelector<HTMLButtonElement>('button')!;
    expect(thinking.textContent).toContain('高');
    const cardSurface = detail()!.closest('[data-hover-card]')!;
    await until('detail card settles', () => !cardSurface.hasAttribute('data-starting-style') && cardSurface.getAnimations().every(animation => animation.playState === 'finished'));
    await page.screenshot({ path: `../../../../../../../test-results/antigravity-model-row-${theme}.png` });
    const box = thinking.getBoundingClientRect();
    expect(box.right, 'the detail card is inside the window').toBeLessThanOrEqual(window.innerWidth);
    await page.elementLocator(thinking).hover();
    const levels = ['低', '中', '高', '超高', '极致'];
    for (const name of levels) await expect.element(page.getByRole('button', { name, exact: true })).toBeVisible();
    await expect.element(page.getByRole('button', { name: '高', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const card = detail()!.closest('[data-hover-card]')!;
    const submenu = page.getByRole('button', { name: '低', exact: true }).element().closest('[data-hover-card]')!;
    await until('menu, detail and submenu settle', () => [panel, card, submenu].every(element =>
      !element.hasAttribute('data-starting-style') && element.getAnimations().every(animation => animation.playState === 'finished')));
    // Rest the pointer on the current level so the menu, its detail and the submenu all stay open for the picture.
    await page.getByRole('button', { name: '高', exact: true }).hover();
    await new Promise(resolve => setTimeout(resolve, 400));
    await page.screenshot({ path: `../../../../../../../test-results/antigravity-thinking-depth-${theme}.png` });
    expect(document.contains(submenu), 'the submenu is still open after the picture').toBe(true);
  } finally {
    root.unmount();
    container.remove();
    document.body.classList.remove(skin, 'gugu-skin');
    if (previousTheme === null) html.removeAttribute('data-theme');
    else html.setAttribute('data-theme', previousTheme);
    await i18n.changeLanguage(previousLanguage);
  }
});
