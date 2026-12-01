import { ProjectManagerStore } from '@renderer/features/projects/stores/project-manager';
import { SidebarStore } from '@renderer/features/sidebar/sidebar-store';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { NavigationHistoryStore } from './navigation-history-store';
import { NavigationStore } from './navigation-store';
import { ResourceMonitorStore } from './resource-monitor-store';
import { snapshotRegistry, type SnapshotRegistry } from './snapshot-registry';
import { bindAppState } from './app-state-ref';

class AppState {
  readonly projects: ProjectManagerStore;
  readonly sidebar: SidebarStore;
  readonly snapshots: SnapshotRegistry;
  readonly history: NavigationHistoryStore;
  readonly navigation: NavigationStore;
  readonly resourceMonitor: ResourceMonitorStore;

  constructor() {
    this.snapshots = snapshotRegistry;
    // Navigation is created further down: the store reads it through this getter only when an event or a call
    // arrives, by which time appState is built.
    this.projects = new ProjectManagerStore(() => this.navigation);
    // #6264 别的机器上的项目与本机项目在同一张项目表里(按 Zed,机器是项目的属性),侧栏只读这一张。
    this.sidebar = new SidebarStore(this.projects);
    // 账号上的项目认本地项目:读这一张项目表,别的机器上的项目在哪台、连没连着照侧栏注入的机器读数(remoteHostsStore.start)。
    accountProjectsStore.attach({
      projects: this.projects.projects,
      machineOf: (projectId) => this.sidebar.machines?.machineOf(projectId) ?? null,
      connected: (deviceId) => this.sidebar.machines?.connected?.(deviceId) === true,
    });
    this.history = new NavigationHistoryStore();
    this.navigation = new NavigationStore(this.history);
    this.resourceMonitor = new ResourceMonitorStore();
    snapshotRegistry.register('navigation', () => this.navigation.snapshot);
    // Save each manual disclosure change immediately, including before a refresh or restart.
    snapshotRegistry.register('sidebar', () => this.sidebar.snapshot);
  }
}

export const appState = new AppState();
// Modules this construction loads read the singleton through app-state-ref (importing this module closed a cycle).
bindAppState(appState);

// Re-export for callers that previously imported sidebarStore from sidebar-store.ts.
export const sidebarStore = appState.sidebar;

export type { AppState };
