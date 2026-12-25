import { expect, it } from 'vitest';
import { appScope } from './app-scope';
import { appShutdownSignal } from './app-shutdown';

it('aborts outstanding import work when the host scope is disposed', async () => {
  expect(appShutdownSignal.aborted).toBe(false);
  await appScope.dispose();
  expect(appShutdownSignal.aborted).toBe(true);
  expect(appShutdownSignal.reason).toMatchObject({ name: 'AbortError', message: 'Application is closing' });
});
