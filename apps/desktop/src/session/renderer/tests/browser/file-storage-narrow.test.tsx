import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { act } from 'react';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { FileStorageDashboard } from '@/components/settings/FileStorageDashboard';
import { i18n } from '@/i18n';
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme';
import '@/i18n/registerSettingsCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';

const longName = 'a-file-name-long-enough-to-be-wider-than-any-phone-screen-without-a-single-space.png';
vi.mock('@/lib/usage/resources', async () => {
  const { replica } = await import('@/lib/replica');
  return { resourceUsage: replica({ name: 'resourceUsage', scope: 'account', read: async () => ({
    items: [{ key: 'storage_bytes', used: 2_000_000_000, reserved: 0, limit: 3_100_000_000 }],
  }) }) };
});
vi.mock('@/lib/fileStorage', () => ({
  markFileStorage: async () => 0,
  readFileStorageOverview: async () => ({
    total_bytes: 2_000_000_000,
    count: 3368,
    classes: { temporary: { bytes: 36_000_000, count: 60 }, image: { bytes: 238_000_000, count: 828 }, kept: { bytes: 1_700_000_000, count: 2480 } },
    groups: [{ chat_id: 'c1', name: 'a group with a rather long name', project: false, bytes: 1, count: 1 }],
    expiring: Array.from({ length: 6 }, (_, index) => ({ chat_id: 'c1', expires_at: '2099-01-01T00:00:00Z', bytes: 1000, class: 'temporary', item_id: `i${index}`, file_name: longName })),
    machines: [{ device_id: 'd1', label: 'a-machine-name-long-enough-to-be-wider-than-a-phone-screen', files: 17, bytes: 799_000 }],
    expiry: null,
    expiring_7d_bytes: 0,
  }),
}));

let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  await page.viewport(360, 800);
  await i18n.changeLanguage('en-US');
  harness = createReactHarness();
  // The phone settings body: 16px of padding each side of a 360px screen.
  harness.container.style.cssText = 'width:328px;margin-left:16px;';
});
afterEach(() => harness.cleanup());

it('keeps the whole dashboard inside a phone-width container and leaves the file name a usable width', async () => {
  await renderWithAppProviders(harness, <FileStorageDashboard />);
  await until('the overview renders', () => harness.container.querySelector('[data-testid="file-storage-file"]') !== null);
  const past = [...harness.container.querySelectorAll('*')].filter((element) => element.getBoundingClientRect().right > window.innerWidth + 0.5);
  expect(past.map((element) => element.outerHTML.slice(0, 80))).toEqual([]);
  expect(harness.container.querySelector('[data-testid="file-storage-file"] td')!.getBoundingClientRect().width).toBeGreaterThan(300);
});

it.each([360, 1000])('explains the group access consequence before cloud deletion at %ipx', async width => {
  await page.viewport(width, 800);
  harness.container.style.width = `${width - 32}px`;
  await i18n.changeLanguage('zh-CN');
  await renderWithAppProviders(harness, <FileStorageDashboard />);
  await until('the real storage dashboard is ready', () => harness.container.querySelector('[data-testid="file-storage-clean"]') !== null);
  await act(async () => { await page.elementLocator(harness.container.querySelector('[data-testid="file-storage-clean"]')!).click(); });
  await until('the deletion confirmation opens', () => document.querySelector('[data-testid="file-storage-clean-confirm"]') !== null);
  const confirmation = document.querySelector('[data-testid="file-storage-clean-confirm"]')!;
  expect(confirmation.textContent).toContain('群成员将无法打开这些文件。');
  expect(confirmation.textContent).toContain('你机器上的文件不受影响。');
  expect(confirmation.textContent).not.toContain('·');
  await page.screenshot({ path: `__screenshots__/file-storage-confirm-${width}.png` });
});

it('leaves a gap between a class\'s size and its file count in the legend', async () => {
  await renderWithAppProviders(harness, <FileStorageDashboard />);
  await until('the overview renders', () => harness.container.querySelector('[data-testid="file-storage-legend-kept"]') !== null);
  const legends = [...harness.container.querySelectorAll('[data-testid^="file-storage-legend-"]')];
  expect(legends.length).toBeGreaterThanOrEqual(2);
  for (const legend of legends) {
    const bytes = legend.querySelector('b')!;
    const size = bytes.getBoundingClientRect();
    // The phone layout groups the facts; measure the count, not its display:contents wrapper.
    const count = bytes.nextElementSibling!.getBoundingClientRect();
    expect(count.left - size.right, legend.textContent).toBeGreaterThanOrEqual(3);
  }
});

it.each([
  ['light', 'en-US', 1.25], ['dark', 'en-US', 1.25],
  ['light', 'zh-CN', 1], ['dark', 'zh-CN', 1],
] as const)('%s %s gives the file total room beside or above its action', async (theme, locale, scale) => {
  await page.viewport(375, 812);
  await i18n.changeLanguage(locale);
  const previousTheme = readThemePreference();
  const root = document.documentElement.style;
  const previousScale = root.getPropertyValue('--text-scale');
  const previousFont = window.__guguFontScale;
  const previousBackground = document.body.style.background;
  try {
    writeThemePreference(theme);
    document.body.style.background = 'var(--bg)';
    root.setProperty('--text-scale', String(scale));
    window.__guguFontScale = scale;
    harness.container.style.cssText = 'width:343px;margin-left:16px;padding-top:16px;';
    await renderWithAppProviders(harness, <FileStorageDashboard />);
    const total = () => harness.container.querySelector<HTMLElement>('[data-testid="file-storage-total"]');
    await until('the overview is ready', () => !!total());
    const summary = total()!.parentElement!;
    const text = summary.lastElementChild!;
    const button = harness.container.querySelector<HTMLElement>('[data-testid="file-storage-clean"]')!;
    const row = summary.parentElement!;
    const range = document.createRange();
    range.selectNodeContents(text);
    const lineBoxes = [...range.getClientRects()];
    const phase = import.meta.env.VITE_Q_CAPTURE;
    if (phase) await page.screenshot({ path: `__screenshots__/Q706-${locale}-${theme}-${phase}.png`, animations: 'disabled' });
    const rowBox = row.getBoundingClientRect();
    const summaryBox = summary.getBoundingClientRect();
    const actionBox = button.getBoundingClientRect();
    expect.soft(getComputedStyle(row).flexWrap, JSON.stringify({ row: rowBox.width, summary: summaryBox.width, button: actionBox.width, text: lineBoxes.map(box => ({ x: box.x, y: box.y, width: box.width })), overflowX: getComputedStyle(row).overflowX })).toBe('wrap');
    expect(lineBoxes.every(box => box.right <= rowBox.right + 1)).toBe(true);
    expect(actionBox.right).toBeLessThanOrEqual(rowBox.right + 1);
    if (locale === 'en-US') expect(actionBox.top).toBeGreaterThanOrEqual(summaryBox.bottom);
    if (locale === 'zh-CN') {
      expect(text.textContent).toContain('3368\u00a0个');
    }
  } finally {
    writeThemePreference(previousTheme);
    document.body.style.background = previousBackground;
    root.setProperty('--text-scale', previousScale);
    window.__guguFontScale = previousFont;
  }
});
