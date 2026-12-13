import type { SidebarStore } from '@renderer/features/sidebar/sidebar-store';
import type { AppState } from './app-state';

/**
 * The app's store singleton for modules that app-state's own construction loads (directly or through other modules):
 * importing app-state from them closed the cycle app-state -> project-manager -> ... -> app-state. app-state binds it
 * right after creating the singleton (the pattern of terminal-lookup.ts / page-sessions-lookup.ts). These are ESM live
 * bindings, so readers keep `appState.x` / `sidebarStore.x` and read them when called, as they read app-state's before.
 */
export let appState!: AppState;
export let sidebarStore!: SidebarStore;

export function bindAppState(state: AppState): void {
  appState = state;
  sidebarStore = state.sidebar;
}
