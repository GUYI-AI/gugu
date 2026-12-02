import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components';

it.each(['api-key', 'unknown', 'platform', 'subscription'] as const)(
  'shows provider currency only for the API-key route (%s)',
  async (costSource) => {
    const mount = document.createElement('div');
    document.body.append(mount);
    const root = createRoot(mount);
    try {
      root.render(<MessageProvider locale="en-US" translate={(key, values) => key === 'composer.cost' ? `Provider cost ${values?.cost}` : key}>
        <ChatComposer onSubmit={() => {}} selectedModel="example"
          contextUsage={{ used: 200, size: 1000, cost: { amount: 12.34, currency: 'USD' }, costSource }} />
      </MessageProvider>);
      await page.getByTestId('context-usage-trigger').click();
      const panel = page.getByTestId('context-usage-panel');
      await expect.element(panel.getByText('20.0%')).toBeVisible();
      const cost = panel.getByText('Provider cost $12.34', { exact: true });
      if (costSource === 'api-key') await expect.element(cost).toBeVisible();
      else expect(cost.query()).toBeNull();
    } finally {
      root.unmount();
      mount.remove();
    }
  },
);
