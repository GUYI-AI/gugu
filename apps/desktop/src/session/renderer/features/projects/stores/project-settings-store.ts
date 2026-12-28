import { onMachineEvent, rpc } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { watchProjectConfig, whileObserved } from '@renderer/features/sessions/workspace-backend/watch-directory';
import { Resource } from '@renderer/lib/stores/resource';
import {
  type ProjectSettings,
  type ProjectSettingsPage,
} from '@shared/core/project-settings/project-settings';
import { projectSettingsChangedChannel } from '@shared/core/projects/projectEvents';

export class ProjectSettingsStore {
  readonly pageData: Resource<ProjectSettingsPage>;
  private readonly _unsubscribeConfigWatch: () => void;
  private readonly _unsubscribeSettingsChanged: () => void;

  constructor(private readonly projectId: string) {
    this.pageData = new Resource(async () => {
      const result = await rpc.projects.getProjectSettingsPage(projectId);
      if (!result.success) {
        throw new Error(
          result.error.type === 'project-not-found'
            ? `Project ${projectId} not found`
            : 'Failed to load project settings'
        );
      }
      return result.data;
    }, [{ kind: 'demand' }]);

    this._unsubscribeConfigWatch = whileObserved([this.pageData], 'data', () =>
      watchProjectConfig(projectId, () => this.pageData.invalidate()));
    this._unsubscribeSettingsChanged = onMachineEvent(machineRegistry.machineOf(projectId), projectSettingsChangedChannel, (data) => {
      if (data.projectId === projectId) {
        this.pageData.invalidate();
      }
    });
  }

  get settings(): ProjectSettings | null {
    return this.pageData.data?.settings ?? null;
  }

  dispose(): void {
    this._unsubscribeConfigWatch();
    this._unsubscribeSettingsChanged();
    this.pageData.dispose();
  }
}
