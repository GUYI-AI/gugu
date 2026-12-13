import { comparer, reaction } from 'mobx';
import { registeredViews } from '@renderer/lib/layout/registered-views';
import { appState } from '@renderer/lib/stores/app-state';
import { auxWindows } from '@renderer/app/aux-windows';
import { commandRegistry } from './registry';
import type { CommandProvider } from './types';

/**
 * Wires a MobX reaction that keeps the task-scope CommandProvider in sync with
 * the active view. Must be called once at app startup (after navigation state
 * is restored). No React dependency — runs entirely off MobX observables.
 */
export function setupViewCommandProvider(): void {
  let releaseView: (() => void) | undefined;
  reaction(
    () => {
      const viewId = appState.navigation.currentViewId;
      const viewParams = appState.navigation.viewParamsStore;
      const sessionId = viewId === 'session' ? viewParams.session?.sessionId : undefined;
      const popOut = sessionId ? auxWindows.windowOfSession(sessionId) : undefined;
      const owner = popOut ? popOut.handle?.document : document;
      return { owner, view: { viewId, params: viewParams[viewId] ?? {} } };
    },
    ({ owner, view: { viewId, params } }) => {
      releaseView?.();
      const def = (
        registeredViews() as unknown as Record<string, { commandProvider?: (p: unknown) => CommandProvider }>
      )[viewId];
      releaseView = owner && def?.commandProvider ? commandRegistry.register(def.commandProvider(params), owner) : undefined;
    },
    { fireImmediately: true, equals: (a, b) => a.owner === b.owner && comparer.structural(a.view, b.view) }
  );
}
