import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import fs from 'node:fs/promises';
import type { CanonicalPath } from '@gugu/session-core/files';
import { sessionExtensionServices } from '../session-extension-services';
import { persistedWorkspacePath } from '@main/core/projects/utils';
import { sessionModelLabel, sessionPlatformModel } from '@main/core/sessions/platform-model-selection';
import { sessionModelFromDecision } from '@main/core/sessions/session-model-fact';
import { knownSessionName } from '@main/core/sessions/session-name';

/**
 * #6615 问题 11: An App program runs in its bundle. Its caller's session and working copy come from
 * the current session record on each call. `workspaceRoot` is null if that folder is absent here.
 */
interface AgentSessionContext {
  sessionId: string;
  projectId: string;
  /** The workspace it runs in (`sessions.workspaceId`): what the window reads its files through. */
  workspaceId: string | null;
  workspaceRoot: CanonicalPath | null;
  /**
   * The model gugu runs this session on, as `listAgents()` gives it (`spawn_model_id`: a Gugu model's `platform:<id>`,
   * else the harness's own id). Null when the session never chose one — not guessed. One switched inside the agent's
   * own terminal (`/model`) is not seen: gugu records the choices made through it (session-model-fact.ts).
   */
  model: string | null;
  /** That model's name as the model menu shows it (`sessionModelLabel`, kept with the decision); null for an engine's own. */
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
export async function agentSessionContext(agentId: string): Promise<AgentSessionContext | null> {
  const session = await sessionExtensionServices.agentRecord(agentId);
  if (!session) return null;
  const recorded = session.workspaceId ? persistedWorkspacePath(session.workspaceId) : null;
  const workspaceRoot = recorded && (await isFolder(recorded)) ? recorded : null;
  const decision = await sessionPlatformModel(agentId);
  const model = sessionModelFromDecision(decision, session.config?.model ?? null).spawn_model_id ?? null;
  const custom = customModelRefFromOption(model);
  const modelLabel = custom ? custom.modelId ?? 'CLI default model' : await sessionModelLabel(agentId, decision, session.provider, session.runtime);
  const agentName = knownSessionName({ id: agentId, config: session.config });
  return { sessionId: agentId, projectId: session.projectId, workspaceId: session.workspaceId ?? null, workspaceRoot, model, modelLabel,
    ...(agentName ? { agentName, sessionTitle: agentName } : {}) };
}
