import { sessionLife } from '../session-life';
import { sessionNameFor } from '../session-name';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { resolveSession, resolveWorkspace } from '@main/core/projects/utils';
import { sessionService } from '@main/core/sessions/session-service';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { admitCreationTurns, bindIdentityThenCreate } from '../session-life-creation';
import { provisionStartIdentity } from '@main/core/acp/runtime-process/host';
import { unbindSessionAgent } from '@main/core/sessionpage/sessionpage-session-agent';
import { createStageLedger } from '@main/lib/stage-ledger';
import type { Session, SessionRuntime } from '@shared/core/sessions/sessions';
import { providerConsumesStartupPrompt } from '@gugu/session-core/agents/plugins';
import { platformOptionId } from '@shared/platform-model-id';
import { getPlugin } from '../../agents/plugin-registry';
import { resolveSessionParent } from '../session-family';
import { attachAgentToSession, type InternalSessionRelations } from '../attach-agent-to-session';
import { archiveSession } from '../archiveSession';
import { bindBirthIdentity, withdrawRefusedCreation } from '../session-birth-identity';
import { sessionPlatformModel } from '../platform-model-selection';
import { recordDeliveredSessionDirectMessage, sendMessage } from '../sendMessage';
import { storedParent } from '../utils';
import { UNATTENDED_SESSION_PERMISSION_MODE } from '../unattended-session-autonomy';
import type { DeliveryEnvelope, SessionRow } from './types';
import { stopSessionTransport } from '../session-transport-stop';
import { rememberActivitySource, withActivitySource } from './activity-link';

// Spawn returns after the local row and first turn are durable. Runtime startup has its own budget.
export const SPAWN_ACTION_BUDGET_MS = 3_000;
const SPAWN_STARTUP_BUDGET_MS = 30_000;

async function startSpawnedSession(projectId: string, session: Session, transport: SessionRuntime): Promise<void> {
  // Session life owns ACP startup and keeps failed sessions available for retry.
  if (transport === 'acp') {
    await admitCreationTurns(session);
    return;
  }
  const sessionId = session.id;
  let transportStarted = false;
  // #4320 A measured session_spawn took 69.6 s with only a provisioning enqueue to locate the stall. Log each startup boundary.
  const ledger = createStageLedger({
    scope: 'sessionpage/session-spawn',
    what: 'spawned session startup',
    fields: { sessionId, transport },
    budgetMs: SPAWN_STARTUP_BUDGET_MS,
  });
  try {
    await sessionService.ensureSessionMounted(sessionId);
    ledger.mark('session-mounted');
    const mounted = resolveSession(projectId, sessionId);
    if (!mounted) throw new Error('spawned session workspace is not mounted');
    // Life starts a session it owns; its first prompt is on the row (config.initialPrompt).
    await sessionLife().startAndAwait(sessionId);
    transportStarted = true;
    ledger.mark('transport-started');
    ledger.settle({ outcome: 'started' });
  } catch (error) {
    ledger.settle({ outcome: 'failed' });
    const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (row) {
      if (transportStarted) {
        try {
          await stopSessionTransport(row);
        } catch (stopError) {
          log.error('spawn session failed to stop its started transport', {
            sessionId, error: stopError instanceof Error ? stopError.message : String(stopError),
          });
        }
      }
      try {
        await archiveSession(projectId, sessionId, { skipTransportStop: true, removeSocialIdentity: false });
      } catch (cleanupError) {
        log.error('spawn session failed to remove its session', {
          sessionId, error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        });
      }
    }
    log.error('spawned session startup failed after id was returned', {
      sessionId, error: error instanceof Error ? error.message : String(error),
    });
  }
}

// Owner 10-14: local, remote and App spawns share ancestry; moving a child in the list must not erase who spawned it.
/** Always record the spawner separately. An explicit parent uses the same ownership and cycle checks as set_parent. */
export async function spawnedBy(
  by: { localSessionId: string } | { deviceId: string; sessionId: string; agentUserId?: string; name?: string },
  parentId?: string | null,
): Promise<{ relations: Omit<InternalSessionRelations, 'spawnedByExtensionId'>; not_reached: string[] }> {
  const spawner = 'localSessionId' in by ? by : { deviceId: by.deviceId, sessionId: by.sessionId };
  const { parent, not_reached } = parentId === undefined
    ? { parent: spawner, not_reached: [] }
    : await resolveSessionParent(undefined, parentId);
  return {
    relations: { ...('localSessionId' in by ? { spawnedBySessionId: by.localSessionId } : { spawnedByRemote: by }), ...storedParent(parent) },
    not_reached,
  };
}

/**
 * 目录 → 它的根工作区,child 就落在那里:与会话页「新建会话」、远端建会话同一步(resolveProjectWorkspace:还没登记的目录
 * 当场登记,不存在就说出来)。不给 = 这台机器的隐式主目录。
 */
export async function directoryPlacement(cwd: string | undefined): Promise<{ projectId: string; workspaceId: string }> {
  const { resolveProjectWorkspace } = await import('../../session-timeline/create-session');
  const resolved = await resolveProjectWorkspace({ projectPath: cwd ?? '' });
  if (!resolved.ok) throw new Error(`${cwd ? `cwd ${cwd}` : 'the task workspace'} on this machine is not available: ${resolved.error.message}`);
  return { projectId: resolved.value.projectId, workspaceId: resolved.value.repositoryWorkspaceId };
}

async function resolveChildEffort(input: ChildSessionInput, thinking: string): Promise<string | undefined> {
  // An explicit null selects the harness model. Only an absent choice inherits.
  const platform = input.platformModel === undefined && input.inheritPlatformModelFrom
    ? await sessionPlatformModel(input.inheritPlatformModelFrom) : input.platformModel;
  const { resolveCreateEffort } = await import('../../session-timeline/create-session');
  const resolved = await resolveCreateEffort({
    harness: input.provider,
    sessionView: input.transport === 'pty' ? 'code' : 'general',
    model: platform ? platformOptionId(platform.modelId) : input.model,
    effort: thinking,
  });
  if (!resolved.ok) throw new Error(`${resolved.error.code}: ${resolved.error.message}`);
  return resolved.value ?? undefined;
}

function childStartupOf(input: ChildSessionInput, prompt: string) {
  const { provider, transport } = input;
  const sessionId = randomUUID();
  const messageId = randomUUID();
  // PTY uses the provider's startup slot when available, otherwise its first turn queues in session-life.
  const initialPrompt = transport === 'pty' && providerConsumesStartupPrompt(getPlugin(provider).capabilities.prompt, transport)
    ? input.envelope(messageId, prompt)
    : undefined;
  // Every ACP cell starts with its first turn queued, so concurrent opens see the turn before startup settles.
  // The first prompt must become a provider turn in the transcript. Claude ACP's old startup shortcut started the engine without that transcript admission.
  const initialQueue = transport === 'acp'
    ? [{ text: input.envelope(messageId, prompt), origin: 'communication' as const, kind: 'session-direct' as const }]
    : undefined;
  return { sessionId, messageId, initialPrompt, initialQueue };
}

type SessionAttachment = Parameters<typeof attachAgentToSession>[0];
type ChildSessionInput = Pick<SessionAttachment, 'projectId' | 'workspaceId' | 'provider' | 'inheritPlatformModelFrom' | 'birthGroup'> & {
  /** ACP creation that needs its identity at once (an App spawn): bind it before the row exists. A creation in a chat
   *  always does (attachAgentToSession admits it there first). */
  bindIdentityFirst?: boolean;
  ledger: ReturnType<typeof createStageLedger>;
  transport: SessionRuntime;
  prompt: string;
  sourceLink?: string;
  title?: string;
  envelope: DeliveryEnvelope;
  model: SessionAttachment['model'];
  thinking?: string;
  platformModel: SessionAttachment['platformModel'];
  /** Answer once it has started (its identity is written then): an App names the agent by it. */
  awaitStart?: boolean;
  relations: InternalSessionRelations;
  signal?: AbortSignal;
};

/** Create and mount the child, make its first turn durable, then start the engine. */
export async function createChildSession(input: ChildSessionInput): Promise<SessionRow> {
  const { ledger, projectId, provider, transport, signal } = input;
  const effort = input.thinking !== undefined ? await resolveChildEffort(input, input.thinking) : undefined;
  const prompt = withActivitySource(input.prompt, input.sourceLink);
  // spec session-graph: an explicit title is the child's addressable name; otherwise the provider supplies its default.
  const title = input.bindIdentityFirst || input.birthGroup ? await sessionNameFor(provider, input.title) : input.title?.trim() || undefined;
  const { sessionId, messageId, initialPrompt, initialQueue } = childStartupOf(input, prompt);
  signal?.throwIfAborted();
  const attach = () => attachAgentToSession({
    id: sessionId,
    projectId,
    workspaceId: input.workspaceId,
    provider,
    agentDisplayName: title,
    // Spawned chat agents have no person in a session page to answer permission prompts. Both transports receive the same policy.
    permissionMode: UNATTENDED_SESSION_PERMISSION_MODE,
    model: input.model,
    effort,
    platformModel: input.platformModel,
    ...(input.inheritPlatformModelFrom ? { inheritPlatformModelFrom: input.inheritPlatformModelFrom } : {}),
    origin: { kind: 'create', firstUtterance: prompt },
    initialPrompt,
    initialQueue,
    ...(initialQueue ? { startupOrigin: 'session-page' as const, initialMessageId: messageId } : {}),
    ...(input.birthGroup ? { birthGroup: input.birthGroup } : {}),
    runtime: transport,
    deferStart: true,
  }, db, input.relations);
  // Created in a chat: bound there now; the chat answers while the engine starts, and the answer is awaited below.
  const birth = input.birthGroup
    ? await bindBirthIdentity({
      sessionId, providerId: provider, projectId, workspaceId: input.workspaceId, displayName: title!, runtime: transport,
      birthGroup: input.birthGroup,
    }).catch((error: unknown) => {
      ledger.settle({ outcome: 'failed' });
      throw error;
    })
    : null;
  const created = input.bindIdentityFirst && transport === 'acp' && !birth
    ? bindIdentityThenCreate(
      async () => {
        const cwd = (await resolveWorkspace(projectId, input.workspaceId))?.path;
        if (!cwd) throw new Error(`workspace ${input.workspaceId} is unknown`);
        const identity = await provisionStartIdentity({ sessionId, providerId: provider, projectId, cwd }, 'fresh', { agentDisplayName: title });
        if (!identity) throw new Error(`session ${sessionId} could not be given an identity`);
      },
      attach,
      () => unbindSessionAgent(sessionId, process.env))
    : attach();
  const session = await created.catch((error: unknown) => {
    ledger.settle({ outcome: 'failed' });
    throw error;
  });
  ledger.mark('child-session-created', { sessionId });
  try {
    signal?.throwIfAborted();
    if (input.sourceLink) await rememberActivitySource(sessionId, input.sourceLink);
  } catch (error) {
    await archiveSession(projectId, sessionId, { skipTransportStop: true, removeSocialIdentity: false });
    ledger.settle({ outcome: 'failed' });
    throw error;
  }
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
  if (!row) throw new Error('spawned session disappeared before startup');
  if (!initialPrompt && !initialQueue) {
    try {
      signal?.throwIfAborted();
      await sendMessage({
        projectId,
        sessionId,
        clientMessageId: messageId,
        text: input.envelope(messageId, prompt),
        kind: 'session-direct',
      });
    } catch (error) {
      await archiveSession(projectId, sessionId, { skipTransportStop: true, removeSocialIdentity: false });
      ledger.settle({ outcome: 'failed' });
      throw error;
    }
    ledger.mark('delegation-enqueued', { sessionId });
  } else if (initialPrompt) {
    // Preserve the transcript even if native startup fails; no provider receipt is needed to show the delegation.
    // A native prompt also needs a transcript row. ACP writes its own from the queued turn.
    recordDeliveredSessionDirectMessage({ sessionId }, { id: messageId, text: initialPrompt });
  }
  if (!resolveSession(projectId, sessionId)) throw new Error('spawned session is not mounted');
  // The child and its delegation are already durable. MCP can return the id while the runtime starts.
  const started = startSpawnedSession(projectId, session, transport);
  if (birth) {
    await birth.admitted.catch(async (error: unknown) => {
      await withdrawRefusedCreation(projectId, sessionId);
      ledger.settle({ outcome: 'failed' });
      throw error;
    });
  }
  if (input.awaitStart) await started;
  ledger.settle({ sessionId });
  return row;
}
