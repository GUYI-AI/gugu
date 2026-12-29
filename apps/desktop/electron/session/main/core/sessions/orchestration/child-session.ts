import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { classifyCreateFailure } from '@main/core/session-timeline/create-failure';
import { sandboxAtBirth } from '@main/core/acp/sandbox-plan';
import { beginCreatedSessionLaunch } from '@main/core/session-timeline/launch-created-session';
import { recordStartFailure } from '@main/core/session-timeline/start-failures';
import { localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import type { createStageLedger } from '@main/lib/stage-ledger';
import type { BirthGroup, CreateSessionError } from '@shared/core/sessions/create-session';
import type { InitialQueuePrompt, SessionRuntime } from '@shared/core/sessions/sessions';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { platformOptionId } from '@shared/platform-model-id';
import type { InternalSessionRelations } from '../build-session-row';
import { createSessionStartingNow } from '../operations/createSession';
import { withdrawRefusedCreation } from '../session-birth-identity';
import { sessionPlatformModel } from '../platform-model-selection';
import { sendMessage } from '../sendMessage';
import { storedParent, type SessionParent } from '../utils';
import { otherMachines } from '../session-family';
import { UNATTENDED_SESSION_PERMISSION_MODE } from '../unattended-session-autonomy';
import type { DeliveryEnvelope, SessionRow } from './types';
import { withActivitySource } from './activity-link';

// Spawn returns after the local row and first turn are durable; it never waits for the runtime to start.
export const SPAWN_ACTION_BUDGET_MS = 3_000;

// Owner 10-14: local, remote and App spawns share ancestry; moving a child in the list must not erase who spawned it.
export function spawnedBy(
  by: { localSessionId: string } | { deviceId: string; sessionId: string; agentUserId?: string; name?: string },
  parent: SessionParent = by,
): Omit<InternalSessionRelations, 'spawnedByExtensionId'> {
  return { ...('localSessionId' in by ? { spawnedBySessionId: by.localSessionId } : { spawnedByRemote: by }), ...storedParent(parent) };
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

type ChildSessionInput = {
  ledger: ReturnType<typeof createStageLedger>;
  projectId: string;
  workspaceId: string;
  /** `workspaceId` is where the calling session itself works (createSession.ts `SessionLineage`). */
  sharesCallerFolder?: boolean;
  provider: AgentProviderId;
  transport: SessionRuntime;
  prompt: string;
  sourceLink?: string;
  title?: string;
  envelope: DeliveryEnvelope;
  model?: string;
  thinking?: string;
  /** null = the harness's own model; absent = none chosen here, so it follows `inheritPlatformModelFrom`. */
  platformModel?: { modelId: string } | null;
  inheritPlatformModelFrom?: string;
  birthGroup?: BirthGroup;
  /** Absent: as the session above it, else the harness's default (`sandboxAtBirth`). */
  sandbox?: boolean;
  /** Answer once its start bound its identity: an App names the agent by it. */
  awaitStart?: boolean;
  relations: InternalSessionRelations;
  signal?: AbortSignal;
};

const refusalOf = (error: CreateSessionError): string =>
  'detail' in error ? error.detail : 'message' in error ? error.message : error.type;

/**
 * A child is a new session like the one a person makes: the caller's choices become its creation parameters, and it is
 * prepared, written and launched by the same steps (createSession.ts, launch-created-session.ts). What a spawn adds is
 * who it descends from, the unattended permission mode and the envelope on its first turn.
 *
 * Until it answers, a failure takes the creation back whole, so the caller can simply spawn again. Once it answered, the
 * session stays: a start that fails is that session's own state (`start_failure`), retried there, and its spawner is
 * told (spawn-start-failure.ts).
 */
/**
 * @@@sandbox-rule - The rule is about an agent that is not sandboxed appearing before somebody else. A person is asked;
 * here an agent or an App starts one and nobody is there to ask, so only 'allow' goes on. A sandboxed one is not the
 * rule's business.
 */
async function assertMayStartIn(chatId: string, { provider, transport, sandbox, relations }: ChildSessionInput) {
  const { spawnedBySessionId, parentSessionId, spawnedByRemote } = relations;
  // Whether this one starts sandboxed, decided as createSession will decide it: what is let in is what runs.
  if (await sandboxAtBirth({ providerId: provider, runtime: transport, asked: sandbox, above: [spawnedBySessionId, parentSessionId] })) return;
  const local = spawnedBySessionId ? await localAgentForSession(spawnedBySessionId, process.env) : null;
  if (await otherMachines().newAgentPolicy(chatId, spawnedByRemote?.agentUserId ?? local?.gugu_user_id ?? null) === 'allow') return;
  throw new Error('沙盒规则：这个群里有别人，没开沙盒的智能体要主人在咕咕里亲自添加；开沙盒起的可以直接进（sandbox: true） / With others in this group, the sandbox rule has your owner add an agent that is not sandboxed in Gugu; a sandboxed one goes straight in (sandbox: true) (invite_confirmation_required)');
}

export async function createChildSession(input: ChildSessionInput): Promise<SessionRow> {
  const { ledger, projectId, provider, transport } = input;
  if (input.birthGroup) await assertMayStartIn(input.birthGroup.chatId, input);
  const effort = input.thinking !== undefined ? await resolveChildEffort(input, input.thinking) : undefined;
  const prompt = withActivitySource(input.prompt, input.sourceLink);
  const sessionId = randomUUID();
  // The first turn is a message in the child's queue, on either transport: it counts as delivered only once the agent
  // took it, waits there through a failed start, and goes before anything sent to the child later.
  const messageId = randomUUID();
  const text = input.envelope(messageId, prompt);
  input.signal?.throwIfAborted();
  const result = await createSessionStartingNow({
    projectId,
    sessionConfig: { version: '1', name: input.title ?? '', initialSession: {
      id: sessionId,
      provider,
      type: transport,
      title: input.title,
      // Spawned chat agents have no person in a session page to answer permission prompts. Both transports receive the same policy.
      permissionMode: UNATTENDED_SESSION_PERMISSION_MODE,
      model: input.model,
      effort,
      platformModel: input.platformModel,
      sandbox: input.sandbox,
      origin: { kind: 'create', firstUtterance: prompt },
      ...(transport === 'acp' ? { initialQueue: [firstTurn(text)], startupOrigin: 'session-page' as const, initialMessageId: messageId } : {}),
    } },
    workspaceConfig: { version: '2', workspace: { kind: 'repository-instance', workspaceId: input.workspaceId } },
    birthGroup: input.birthGroup,
  }, {
    relations: { ...input.relations, ...(input.sourceLink ? { activitySourceLinks: [input.sourceLink] } : {}) },
    inheritPlatformModelFrom: input.inheritPlatformModelFrom,
    sharesCallerFolder: input.sharesCallerFolder,
  });
  if (!result.success) {
    ledger.settle({ outcome: 'failed' });
    throw new Error(refusalOf(result.error));
  }
  ledger.mark('child-session-created', { sessionId });
  const { admitted } = result.data;
  let answer!: (answered: boolean) => void;
  answering.set(sessionId, new Promise((resolve) => { answer = resolve; }));
  try {
    await launchChild(input, { sessionId, messageId, text }, admitted);
    const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
    if (!row) throw new Error('spawned session disappeared before it was answered');
    ledger.settle({ sessionId });
    answer(true);
    return row;
  } catch (error) {
    ledger.settle({ outcome: 'failed' });
    answer(false);
    // The chat's answer first: an admission still in flight would seat an agent whose session is gone.
    await admitted;
    await withdrawRefusedCreation(projectId, sessionId);
    throw error;
  } finally {
    answering.delete(sessionId);
  }
}

const firstTurn = (text: string): InitialQueuePrompt => ({ text, origin: 'communication', kind: 'session-direct' });

/** Creations not answered yet, by session: resolves whether the spawner got the child (else it got the error instead). */
const answering = new Map<string, Promise<boolean>>();
export const spawnAnswered = async (sessionId: string): Promise<boolean> => await answering.get(sessionId) ?? true;

async function launchChild(
  input: ChildSessionInput, { sessionId, messageId, text }: { sessionId: string; messageId: string; text: string },
  admitted: Promise<{ success: true } | { success: false; error: CreateSessionError }>,
): Promise<void> {
  const { projectId, transport, signal } = input;
  signal?.throwIfAborted();
  if (transport === 'pty') await sendMessage({ projectId, sessionId, clientMessageId: messageId, text, kind: 'session-direct' });
  const { outcome } = await beginCreatedSessionLaunch({ sessionId, projectId, runtime: transport });
  // Created in a chat: the engine starts while the chat answers.
  const admission = await admitted;
  if (!admission.success) throw new Error(refusalOf(admission.error));
  const failure = outcome.then(async (launched) => {
    if (launched.ok) return null;
    recordStartFailure(sessionId, classifyCreateFailure(launched.code, launched.detail, { platformModel: !!await sessionPlatformModel(sessionId) }));
    log.error('spawned session did not start; it stays for retry', { sessionId, code: launched.code, error: launched.detail });
    return launched.detail;
  });
  if (!input.awaitStart) {
    // Nobody waits for this start, and it can end after the database closed (quit): a reason that cannot be recorded is logged.
    void failure.catch((error: unknown) => log.error('could not record why a spawned session did not start', { sessionId, error: String(error) }));
    return;
  }
  const reason = await failure;
  // Without an identity there is nothing to answer an App with: it is taken back, not left as an agent the App cannot name.
  if (reason && !await localAgentForSession(sessionId, process.env)) throw new Error(reason);
}
