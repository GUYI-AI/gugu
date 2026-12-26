import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { i18n } from '@/i18n';
import { ComboboxTrigger } from '@renderer/lib/ui/combobox';
import { BranchSelector } from '@renderer/lib/components/branch-selector';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';

it('uses the app language for search, refresh and empty results in the pull request branch picker', async () => {
  const language = i18n.language;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await i18n.changeLanguage('zh-CN');
    const refresh = vi.fn();
    root.render(<SessionLocalizationProvider>
      <BranchSelector trigger={<ComboboxTrigger aria-label="base">main</ComboboxTrigger>} remoteOnly branches={[]} onValueChange={() => {}} onRefresh={refresh} />
    </SessionLocalizationProvider>);
    const trigger = page.getByRole('combobox', { name: 'base' });
    await trigger.click();
    await expect.element(page.getByPlaceholder('搜索分支')).toBeVisible();
    const button = page.getByRole('button', { name: '刷新分支', exact: true });
    await button.click();
    expect(refresh).toHaveBeenCalledOnce();
    await expect.element(page.getByText('暂无分支')).toBeVisible();
  } finally {
    root.unmount();
    host.remove();
    await i18n.changeLanguage(language);
  }
});
