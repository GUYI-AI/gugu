import { afterEach, expect, it } from 'vitest';
import { i18n } from '@/i18n';
import { harnessCatalogToEfforts } from '@shared/core/agents/create-efforts';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { CODEX_EFFORT_OPTIONS } from '../../../../../../../../packages/session-plugins/src/agents/impl/codex/efforts';
import { localizeEffortOptions } from './effort-options';

const previousLanguage = i18n.language;
afterEach(async () => { await i18n.changeLanguage(previousLanguage); });

/** What codex 0.177 reports for gpt-6.3-astra: the usual six levels plus `persistent`. */
const ASTRA_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

function astraMenu(extra: string[] = []) {
  const efforts = harnessCatalogToEfforts({
    kind: 'ready',
    models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }],
    selected: 'gpt-6.3-astra',
    efforts: [...ASTRA_LEVELS, ...extra].map((id) => ({ id, name: id })),
    selectedEffort: 'medium',
  }, CODEX_EFFORT_OPTIONS);
  const options = localizeEffortOptions(efforts?.options ?? null, translateSessionMessage);
  return Object.values(options ?? {}).map((option) => option.name);
}

it('names every codex level in English in an English shell', async () => {
  await i18n.changeLanguage('en-US');
  expect(astraMenu()).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultra', 'Persistent']);
});

it('names every codex level from the Chinese dictionary in a Chinese shell', async () => {
  await i18n.changeLanguage('zh-CN');
  expect(astraMenu()).toEqual(['低', '中', '高', '超高', '极致', '超量', '持续']);
});

it('keeps the known levels in the shell language when the harness adds a level of its own', async () => {
  await i18n.changeLanguage('en-US');
  expect(astraMenu(['vendor-only'])).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultra', 'Persistent', 'vendor-only']);
});
