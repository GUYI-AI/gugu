import { ProjectManagerStore } from '@renderer/features/projects/stores/project-manager';
import { SidebarStore } from '@renderer/features/sidebar/sidebar-store';
import { NavigationHistoryStore } from './navigation-history-store';
import { NavigationStore } from './navigation-store';
import { ResourceMonitorStore } from './resource-monitor-store';
import { keepInWorkspace } from '@/lib/workspace/workspace';
import { bindAppState } from './app-state-ref';

class AppState {
  readonly projects: ProjectManagerStore;
  readonly sidebar: SidebarStore;
  readonly history: NavigationHistoryStore;
  readonly navigation: NavigationStore;
  readonly resourceMonitor: ResourceMonitorStore;
  private shellKeepers: Array<() => void> = [];

  constructor() {
    // Navigation is created further down: the store reads it through this getter only when an event or a call
    // arrives, by which time appState is built.
    this.projects = new ProjectManagerStore(() => this.navigation);
    // #6264 别的机器上的项目与本机项目在同一张项目表里(按 Zed,机器是项目的属性),侧栏只读这一张。
    this.sidebar = new SidebarStore(this.projects);
    this.history = new NavigationHistoryStore();
    this.navigation = new NavigationStore(this.history);
    this.resourceMonitor = new ResourceMonitorStore();
  }

  /**
   * The workspace's shell: each change is kept at once, including before a refresh or restart. Call once the account's
   * own shell is restored: a keeper writes into whichever account is shown when a value changes.
   */
  keepShell(): void {
    this.dropShellKeepers();
    this.shellKeepers = [
      keepInWorkspace('shell', 'navigation', () => this.navigation.snapshot),
      keepInWorkspace('shell', 'sidebar', () => this.sidebar.snapshot),
    ];
  }

  /**
   * The account's page went away. These stores outlive it, so what they hold of that account goes: otherwise the next
   * account opens its session, goes back to it, and saves it as its own place.
   */
  forgetAccount(): void {
    this.dropShellKeepers();
    this.navigation.forgetAccount();
    this.history.forgetAccount();
    this.sidebar.forgetAccount();
    this.projects.forgetAccount();
  }

  private dropShellKeepers(): void {
    for (const stop of this.shellKeepers.splice(0)) stop();
  }
}

export const appState = new AppState();
// Modules this construction loads read the singleton through app-state-ref (importing this module closed a cycle).
bindAppState(appState);

// Re-export for callers that previously imported sidebarStore from sidebar-store.ts.
export const sidebarStore = appState.sidebar;

export type { AppState };
