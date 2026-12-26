import { sandboxedAround } from '@main/core/acp/sandboxed-projects';
import { projectManager } from '@main/core/projects/project-manager';
import { getEffectiveSessionSettings } from '@main/core/projects/settings/effective-session-settings';
import { resolveWorkspace } from '@main/core/projects/utils';
import type { LifecycleScriptType } from '@shared/core/sessions/provisionEvents';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { runLifecycleScriptWithPolicy } from './lifecycle-script-coordinator';

async function scriptsOf(projectId: string, workspaceId: string) {
  const [workspace, project] = [await resolveWorkspace(projectId, workspaceId), projectManager.getProject(projectId)];
  if (!workspace || !project) throw new Error(`Workspace ${workspaceId} is not open`);
  const settings = await project.settings.get();
  const effective = await getEffectiveSessionSettings({ projectSettings: project.settings, sessionFs: workspace.fileSystem, sessionConfigPath: workspace.configPath });
  return { workspace, settings, scripts: effective.scripts ?? {}, shellSetup: effective.shellSetup ?? settings.shellSetup };
}

/**
 * @@@scripts-by-hand - in a project a sandbox has run in, Gugu runs none of its scripts by itself: its agent could have
 * changed what they run. The session page names those that would have run and lets the person run each.
 */
export const heldScriptsController = createRPCController({
  held: async (projectId: string, workspaceId: string): Promise<LifecycleScriptType[]> => {
    const { workspace, settings, scripts } = await scriptsOf(projectId, workspaceId);
    if (!await sandboxedAround(workspace.path)) return [];
    const automatic = { setup: settings.autoRunSetupScriptOnSessionCreation ?? true, run: settings.autoRunRunScriptOnSessionCreation ?? false, teardown: true };
    return (['setup', 'run', 'teardown'] as const).filter((type) => automatic[type] && scripts[type]);
  },

  /** Settles when it has ended; `run`, which may go on for as long as the project is open, once it has started. */
  run: async (projectId: string, workspaceId: string, type: LifecycleScriptType): Promise<boolean> => {
    const { workspace, scripts, shellSetup } = await scriptsOf(projectId, workspaceId);
    const script = scripts[type];
    if (!script) return false;
    const { kind } = await runLifecycleScriptWithPolicy({
      workspace, projectId, workspaceId, type, script, shellSetup, origin: 'manual', logPrefix: 'heldScripts',
      policy: { respawnAfterExit: type !== 'teardown', waitForExit: type !== 'run', logFailure: true, surfaceFailure: true, continueOnFailure: true },
    });
    return kind === 'succeeded';
  },
});
