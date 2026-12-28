import { err, ok, type Result } from '@gugu/session-shared';
import type { IInitializable } from '@gugu/session-shared';
import { events } from '@main/lib/events';
import { HookCore, type Hookable } from '@main/lib/hookable';
import { log } from '@main/lib/logger';
import {
  type ProjectSettingsPatch,
  type ProjectSettings,
  type ProjectSettingsPage,
} from '@shared/core/project-settings/project-settings';
import { projectSettingsChangedChannel } from '@shared/core/projects/projectEvents';
import type { UpdateProjectSettingsError } from '@shared/projects';
import { projectManager } from '../project-manager';
import type { ProjectProvider } from '../project-provider';

type ProjectSettingsHooks = {
  'project-settings:changed': (event: {
    projectId: string;
    settings: ProjectSettings;
  }) => void | Promise<void>;
};

class ProjectSettingsService implements Hookable<ProjectSettingsHooks>, IInitializable {
  private readonly _hooks = new HookCore<ProjectSettingsHooks>((name, e) =>
    log.error(`ProjectSettingsService: ${String(name)} hook error`, e)
  );
  private _disposeRendererBridge: (() => void) | null = null;

  on<K extends keyof ProjectSettingsHooks>(name: K, handler: ProjectSettingsHooks[K]) {
    return this._hooks.on(name, handler);
  }

  initialize(): void {
    this._disposeRendererBridge?.();
    this._disposeRendererBridge = this.on('project-settings:changed', ({ projectId }) => {
      events.emit(projectSettingsChangedChannel, { projectId });
    });
  }

  async getProjectSettingsPage(
    projectId: string
  ): Promise<Result<ProjectSettingsPage, UpdateProjectSettingsError>> {
    const project = this.requireProject(projectId);
    if (!project.success) return project;
    return ok({ settings: await project.data.settings.get() });
  }

  async patchProjectSettings(
    projectId: string,
    patch: ProjectSettingsPatch
  ): Promise<Result<ProjectSettings, UpdateProjectSettingsError>> {
    const project = this.requireProject(projectId);
    if (!project.success) return project;

    const result = await project.data.settings.patch(patch);
    if (!result.success) return result;

    const updatedSettings = await project.data.settings.get();
    this.emitSettingsChanged(projectId, updatedSettings);
    return ok(updatedSettings);
  }

  private requireProject(projectId: string): Result<ProjectProvider, UpdateProjectSettingsError> {
    const project = projectManager.getProject(projectId);
    return project ? ok(project) : err({ type: 'project-not-found' });
  }

  private emitSettingsChanged(projectId: string, settings: ProjectSettings): void {
    this._hooks.callHookBackground('project-settings:changed', { projectId, settings });
  }
}

export const projectSettingsService = new ProjectSettingsService();
