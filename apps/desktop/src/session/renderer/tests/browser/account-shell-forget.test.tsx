import { expect, it } from 'vitest';
import { appState } from '@renderer/lib/stores/app-state';
import { readWorkspace } from '@/lib/workspace/workspace';

// The stores behind the shell outlive an account's page (another account is shown in the same window).
it("leaves nothing of one account's place for the next, and keeps that account's saved place", () => {
  appState.forgetAccount();
  appState.keepShell();
  appState.navigation.navigate('session', { projectId: 'first-project', sessionId: 'first-session' });
  appState.navigation.navigate('screen');
  const saved = readWorkspace('shell', 'navigation');
  expect(saved).toEqual(appState.navigation.snapshot);
  expect(appState.history.canGoBack).toBe(true);

  appState.forgetAccount();
  expect(appState.navigation.snapshot).toEqual({ currentViewId: 'home', viewParams: {} });
  expect(appState.history.canGoBack).toBe(false);
  // Leaving writes nothing, and nor does a change before the next account's own place is restored.
  appState.navigation.navigate('screen');
  expect(readWorkspace('shell', 'navigation')).toEqual(saved);
});
