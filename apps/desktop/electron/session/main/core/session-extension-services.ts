import { and, eq } from 'drizzle-orm';
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { events } from '../lib/events';
import { log } from '../lib/logger';
import './host-locale';

const loadDatabase = () => Promise.all([import('../db/client'), import('../db/schema')]);

export { events, log };
export { projectEvents } from './projects/project-events';
export { sessionEvents } from './sessions/session-events';
import '../app/window';
import '../utils/userEnv';
export { activitySignal } from './activity/signals';
import './mcp/owned-stdio-transport';
import './password-vault/host-password-vault';
import './runtime/review-git-env';
import './utils/exec';
export { removeTreeSync } from './utils/remove-tree';
export { MACHINE_FILE_STREAM } from './files/machine-file-streams';
export { createWorkspaceUploads, inWorkspace, readWorkspaceChunk, streamFileRange, WorkspaceTransferError, type WorkspaceWriteChunk } from './files/workspace-transfer';

export const getLocalSessionSource = async () => (await import('./session-import/host-source')).getLocalSessionSource();
export const sessionHistoryGrouping = () => Promise.all([import('./session-history/local-session-group'), import('./session-history/repo-root')]);
export const fileRuntime = () => import('./extension-file-runtime');
export const remoteMachines = async () => (await import('./sessions/session-family')).otherMachines;
export const machineLocalProject = async () => (await import('./projects/project-public-id')).machineLocalProjectOf;
export const projectRootFolder = async () => (await import('./projects/operations/project-folders')).projectRootFolder;
export const projectFolderOfWorkspace = async (workspaceId: string) => (await import('./projects/operations/project-folders')).projectFolderOfWorkspace(workspaceId);
export const persistedWorkspacePath = async (workspaceId: string) => (await import('./projects/utils')).persistedWorkspacePath(workspaceId);
export const resolveWorkspace = async (projectId: string, workspaceId: string) => (await import('./projects/utils')).resolveWorkspace(projectId, workspaceId);
export const appVersion = async () => (await import('./app/utils')).resolveAppVersion();
export const projectGroupBindings = async () => (await import('./projects/operations/device-project-records')).recordedProjectGroupBindings();
export async function sessionProject(sessionId: string) {
  const [{ db }, { sessions }] = await loadDatabase();
  const [session] = await db.select({ projectId: sessions.projectId, archivedAt: sessions.archivedAt })
    .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  return session;
}

export async function agentRecord(sessionId: string) {
  const [{ db }, { sessions }] = await loadDatabase();
  const { id, workspaceId, projectId, config, provider, runtime } = sessions;
  const [session] = await db.select({ id, workspaceId, projectId, config, provider, runtime })
    .from(sessions).where(eq(id, sessionId)).limit(1);
  return session;
}

type AgentRecord = NonNullable<Awaited<ReturnType<typeof agentRecord>>>;
export const agentName = async (id: string, config: AgentRecord['config']) => (await import('./sessions/session-name')).knownSessionName({ id, config });

export async function agentModel(id: string, fallback: string | null, provider: string | null, runtime: string | null) {
  const [{ sessionPlatformModel, sessionModelLabel }, { sessionModelFromDecision }] = await Promise.all([
    import('./sessions/platform-model-selection'), import('./sessions/session-model-fact'),
  ]);
  const decision = await sessionPlatformModel(id);
  const model = sessionModelFromDecision(decision, fallback).spawn_model_id ?? null;
  const custom = customModelRefFromOption(model);
  return { model, modelLabel: custom ? custom.modelId ?? 'CLI default model' : await sessionModelLabel(id, decision, provider, runtime) };
}

export async function sessionIndexFacts() {
  const [{ db }, { projectRemotes, projects, sessions }] = await loadDatabase();
  return Promise.all([
    db.select({ projectId: sessions.projectId, projectPath: projects.path, projectName: projects.name })
      .from(sessions).innerJoin(projects, eq(projects.id, sessions.projectId)),
    db.select({ path: projects.path, url: projectRemotes.remoteUrl }).from(projects)
      .leftJoin(projectRemotes, and(eq(projectRemotes.projectId, projects.id), eq(projectRemotes.remoteName, 'origin'))),
  ]);
}
