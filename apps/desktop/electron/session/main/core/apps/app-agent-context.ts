import fs from 'node:fs/promises';
import type { CanonicalPath } from '@gugu/session-core/files';
import * as sessionServices from '../session-extension-services';
import { birthGroupOfConfig } from '@shared/core/sessions/create-session';
import { windowWorkspaceRequest } from './app-workspace-account';

/** #6615: Each App call reads the session's current record. `workspaceRoot` is null when absent here. */
export interface AgentSessionContext {
  birthChatId?: string;
  agentId?: string;
  sessionId: string;
  projectId: string;
  /** The workspace it runs in (`sessions.workspaceId`): what the window reads its files through. */
  workspaceId: string | null;
  workspaceRoot: CanonicalPath | null;
  /** Gugu's recorded `spawn_model_id`, as in `listAgents()`. Terminal `/model` changes are outside this record. */
  model: string | null;
  /** The menu label for a platform or custom model, when available. */
  modelLabel: string | null;
  /** The canonical task/agent name, never inferred from the model label. */
  agentName?: string;
  /** Compatibility alias for the same task name; there is no separate session title. */
  sessionTitle?: string;
}

const isFolder = (path: string) => fs.stat(path).then((found) => found.isDirectory(), () => false);

/**
 * A session on this computer, as main knows it: its project, where its working copy is and its model — the one answer
 * for an App tool call's `_meta` and for every `gugu.files` call naming `{ session }` (真源原则 13). Null: no such session here.
 */
export async function agentSessionContext(agentId: string, includeAgent = false): Promise<AgentSessionContext | null> {
  const window = windowWorkspaceRequest();
  if (window) return window.session(agentId, includeAgent);
  const session = await sessionServices.agentRecord(agentId);
  if (!session) return null;
  const recorded = session.workspaceId ? await sessionServices.persistedWorkspacePath(session.workspaceId) : null;
  const workspaceRoot = recorded && (await isFolder(recorded)) ? recorded : null;
  const { model, modelLabel } = await sessionServices.agentModel(agentId, session.config?.model ?? null, session.provider, session.runtime);
  const agentName = await sessionServices.agentName(agentId, session.config);
  const birthChatId = birthGroupOfConfig(session.config)?.chatId;
  const address = includeAgent ? (await sessionServices.appAgentRoster(process.env)).get(agentId) : undefined;
  return { sessionId: agentId, projectId: session.projectId, workspaceId: session.workspaceId ?? null, workspaceRoot, model, modelLabel,
    ...(birthChatId ? { birthChatId } : {}), ...(address ? { agentId: address } : {}),
    ...(agentName ? { agentName, sessionTitle: agentName } : {}) };
}
