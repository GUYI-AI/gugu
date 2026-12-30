import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config';
import { messageForUser } from '@/lib/userFacingError';
import { safeFailureLine } from '@renderer/features/sessions/gugu-reason';
import type { AgentAuthStatus, SubscriptionPlanReading, SubscriptionUsageReading } from '@gugu/session-core/agents/plugins';
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client';
import { replica, useReplica, UNKNOWN, type Reading } from '@/lib/replica';

/** Every subscription reading of a machine (or one provider on it): `refreshTag(SUBSCRIPTIONS, machine?, providerId?)`. */
export const SUBSCRIPTIONS = 'subscriptions';

/**
 * 套餐、用量、连接与登录读数 —— 一份读数一个读模型(这台设备上、按机器和那一家):「订阅」页、资源库「账号」那一行、
 * 新建任务里的面板读的是同一份(product spec「在哪」),❌ 各问各的。机器 null = 这台。
 * 每个咕咕账号各有自己的连接:读数跟着账号走,换了账号不留上一个的;断网也照读(`networkMode`),答话的是这台机器。
 */

const SUBSCRIPTION_STALE_MS = 30_000;
type Machine = string | null;

async function readPlan(machine: string | null, providerId: string): Promise<SubscriptionPlanReading> {
  const result = await (await getAgentConfigRuntimeClient(machine)).readSubscription({ providerId });
  if (!result.success) throw new Error(errorText(result.error));
  return result.data;
}

async function readUsage(machine: string | null, providerId: string, force: boolean, connectionId?: string): Promise<SubscriptionUsageReading> {
  const result = await (await getAgentConfigRuntimeClient(machine)).readSubscriptionUsage({ providerId, force, connectionId });
  // The host's own failure rides as `cause`: `failureReason` tells whether any copy knows it.
  if (!result.success) throw new Error(errorText(result.error), { cause: result.error });
  if (connectionId) rereadPlanAfterReading(machine, providerId, connectionId, result.data);
  // A host that answers "could not read" (no windows, reason `error`) failed this read as a thrown failure does: the same
  // retry, the same failure said. Not signed in, not reported and the rest are answers, not failures.
  // One that refuses its figures (they may be another account's) is an answer: the last figures must not stay behind it.
  if (result.data.kind === 'unavailable' && result.data.reason === 'error' && !result.data.replacesPrevious) throw new Error(errorText(result.data.message ?? ''), { cause: result.data.message ?? '' });
  return result.data;
}

/** A provider's plan on a machine when it has no connections to manage; a connection's plan is `connectionDetails`' (❌ asked twice). */
export const subscriptionPlan = replica({
  name: 'subscriptionPlan',
  scope: 'account',
  networkMode: 'always',
  tags: [SUBSCRIPTIONS],
  read: (_account: string, machine: Machine, providerId: string) => readPlan(machine, providerId),
  fresh: SUBSCRIPTION_STALE_MS,
  persist: { maxBytes: 1024, maxEntries: 4 },
});

const usageModel = {
  scope: 'account',
  networkMode: 'always',
  tags: [SUBSCRIPTIONS],
  read: (_account: string, machine: Machine, providerId: string, connectionId: string | null) => readUsage(machine, providerId, false, connectionId ?? undefined),
  fresh: SUBSCRIPTION_STALE_MS,
  // A usage service that blinks is read once more before the failure is said; until then the reading is still on its way.
  retry: 1,
} as const;

export const subscriptionUsage = replica({ name: 'subscriptionUsage', ...usageModel });

/**
 * Antigravity's reading starts agy and waits for its status line (seconds), so its last reading is kept across restarts
 * and shown, with the time it was read, while the next one is on its way. It names the account its figures belong to:
 * `useSubscriptionUsage` shows a kept one only under that same account.
 */
const antigravitySubscriptionUsage = replica({
  name: 'antigravitySubscriptionUsage',
  ...usageModel,
  read: async (_account: string, machine: Machine, providerId: string, connectionId: string | null) => {
    const reading = await readUsage(machine, providerId, false, connectionId ?? undefined);
    if (reading.kind === 'windows' && reading.account && connectionId !== null) nameRowAfterReading(machine, providerId, connectionId, reading.account);
    return reading;
  },
  persist: { maxBytes: 4096, maxEntries: 8 },
});

/**
 * A keychain sign-in names no account until agy's status line has (the host remembers it from then on). The row's sign-in
 * is read again so it names that account: the figures are shown against it, stale or not, instead of hidden for good.
 */
function nameRowAfterReading(machine: Machine, providerId: string, connectionId: string, account: string): void {
  const named = (status: AgentAuthStatus | undefined) => status?.kind === 'authenticated' && status.account?.trim().toLowerCase() === account.trim().toLowerCase();
  if (!named(connectionDetails.peekValue(machine, providerId, connectionId)?.status)) void connectionDetails.refresh(machine, providerId, connectionId);
  if (!named(connectionAvailability.peekValue(machine, providerId, connectionId))) void connectionAvailability.refresh(machine, providerId, connectionId);
}

/** The host names a plan from the latest usage answer: a row still showing another one is read again. */
function rereadPlanAfterReading(machine: Machine, providerId: string, connectionId: string, reading: SubscriptionUsageReading): void {
  const current = reading.currentPlan?.plan;
  if (!current) return;
  const shown = connectionDetails.peekValue(machine, providerId, connectionId)?.plan;
  if (shown?.payer === 'subscription' && shown.plan !== current) void connectionDetails.refresh(machine, providerId, connectionId);
}

function usageModelOf(providerId: string) {
  return providerId === 'antigravity' ? antigravitySubscriptionUsage : subscriptionUsage;
}

/** The connections a provider has on a machine. */
export const harnessConnections = replica({
  name: 'harnessConnections',
  scope: 'account',
  networkMode: 'always',
  tags: [SUBSCRIPTIONS],
  read: async (_account: string, machine: Machine, providerId: string): Promise<HarnessConnection[]> => {
    const result = await (await getAgentConfigRuntimeClient(machine)).listConnections({ providerId });
    if (!result.success) throw new Error(errorText(result.error));
    return result.data;
  },
  fresh: SUBSCRIPTION_STALE_MS,
  persist: { maxBytes: 1024, maxEntries: 4 },
});

/** One connection's sign-in reading and plan (`planError`: the plan could not be read; the sign-in reading still stands). */
export const connectionDetails = replica({
  name: 'connectionDetails',
  scope: 'account',
  networkMode: 'always',
  tags: [SUBSCRIPTIONS],
  read: async (_account: string, machine: Machine, providerId: string, connectionId: string) => {
    const client = await getAgentConfigRuntimeClient(machine);
    const input = { providerId, connectionId };
    const [status, plan] = await Promise.all([client.refreshAuthStatus(input), client.readSubscription(input)]);
    if (!status.success) throw new Error(errorText(status.error));
    return { status: status.data, plan: plan.success ? plan.data : null, ...(plan.success ? {} : { planError: errorText(plan.error) }) };
  },
  fresh: SUBSCRIPTION_STALE_MS,
  persist: { maxBytes: 1024, maxEntries: 6 },
});

/** One connection's sign-in, read without the plan (a fast first reading while the plan's tier probe runs). */
export const connectionAvailability = replica({
  name: 'connectionAvailability',
  scope: 'account',
  networkMode: 'always',
  tags: [SUBSCRIPTIONS],
  read: async (_account: string, machine: Machine, providerId: string, connectionId: string): Promise<AgentAuthStatus> => {
    const result = await (await getAgentConfigRuntimeClient(machine)).refreshAuthStatus({ providerId, connectionId });
    if (!result.success) throw new Error('message' in result.error ? result.error.message : result.error.type);
    return result.data;
  },
  fresh: SUBSCRIPTION_STALE_MS,
});

/** Explicit refresh retains original figures and their timestamp if a vendor request fails. */
async function refreshConnectionUsage(machine: Machine, providerId: string, connectionId: string): Promise<void> {
  const model = usageModelOf(providerId);
  const target = model.at(machine, providerId, connectionId);
  const previous = model.peek(machine, providerId, connectionId);
  try { target.set(await readUsage(machine, providerId, true, connectionId)); }
  catch (error) {
    const message = errorText(error);
    target.set(previous.state === 'value' && previous.value.kind === 'windows'
      ? { ...previous.value, refreshError: message }
      : { kind: 'unavailable', reason: 'error', message, readAt: Date.now() });
    throw error;
  }
}

/** Refresh each account on the captured device, including accounts that are not selected. */
export async function refreshModelSubscriptions(machine: Machine, providers: readonly string[]): Promise<void> {
  const outcomes = await Promise.allSettled(providers.map(async providerId => {
    await harnessConnections.refresh(machine, providerId);
    const accounts = harnessConnections.peek(machine, providerId);
    if (accounts.state !== 'value') throw new Error('Could not read connections');
    const details = await Promise.allSettled(accounts.value.map(async ({ id }) => {
      await connectionDetails.refresh(machine, providerId, id);
      const detail = connectionDetails.peek(machine, providerId, id);
      if (detail.state !== 'value') throw new Error('Could not read account status');
      if (detail.value.status.kind === 'authenticated' && detail.value.plan?.payer === 'subscription') {
        await refreshConnectionUsage(machine, providerId, id);
      }
    }));
    const failed = details.find((item): item is PromiseRejectedResult => item.status === 'rejected');
    if (failed) throw failed.reason;
  }));
  const failed = outcomes.find((item): item is PromiseRejectedResult => item.status === 'rejected');
  if (failed) throw failed.reason;
}

export function useSubscriptionPlan(machine: Machine, agentId: string, enabled = true) {
  return useReplica(subscriptionPlan, enabled ? [machine, agentId] : null);
}

/** When this run of Gugu began: a reading read before it is a kept one. */
const RUN_STARTED_AT = Date.now();

/**
 * `account`: the account the row shows. Antigravity figures are shown only when they name that account. A row that names
 * none (a keychain sign-in) has nothing to hold a kept reading against: it shows only one read in this run, and otherwise
 * waits for the read on its way.
 */
export function useSubscriptionUsage(machine: Machine, agentId: string, connectionId: string | undefined, enabled: boolean, account?: string): Reading<SubscriptionUsageReading> {
  const usage = useReplica(usageModelOf(agentId), enabled ? [machine, agentId, connectionId ?? null] : null);
  if (agentId !== 'antigravity' || usage.state !== 'value' || usage.value.kind !== 'windows') return usage;
  const owner = usage.value.account?.trim().toLowerCase();
  // No account to hold it against (a keychain sign-in agy has not named yet): only figures read while Gugu runs now, never
  // a kept one from before, which may be another sign-in's. Past `fresh` they stay: a stale reading is replaced, not hidden.
  if (!account) return usage.value.readAt >= RUN_STARTED_AT ? usage : UNKNOWN;
  if (owner === account.trim().toLowerCase()) return usage;
  // Another account's figures: said so, never shown and never a wait that does not end.
  return { ...usage, value: { kind: 'unavailable', reason: 'account-mismatch', readAt: usage.value.readAt, replacesPrevious: true } };
}

/** 连接动作被主进程拒绝:带着线上的原始错误,界面认得的就按自己的语言写,不认得的照 `message` 显示。 */
export class ConnectionActionError extends Error {
  constructor(readonly failure: unknown) {
    super(errorText(failure));
    this.name = 'ConnectionActionError';
  }
}

/** 因有会话正在工作而没切成:哪一家、几个。旧主进程不带这个字段,返回 null。 */
export function sessionsBusyOf(error: unknown): { providerId: string; count: number } | null {
  if (!(error instanceof ConnectionActionError)) return null;
  const failure = error.failure;
  if (!failure || typeof failure !== 'object' || !('sessionsBusy' in failure)) return null;
  const busy = failure.sessionsBusy;
  if (!busy || typeof busy !== 'object' || !('providerId' in busy) || !('count' in busy)) return null;
  return typeof busy.providerId === 'string' && typeof busy.count === 'number' ? { providerId: busy.providerId, count: busy.count } : null;
}

/**
 * A failure as the person's language says it, or null when no copy knows it: `messageForUser` then only cleans the host's own
 * line (an English "Usage service offline"), which a surface does not show. Takes a read's error (its host failure is the
 * `cause`) or the failure itself.
 */
export function failureReason(failure: unknown): string | null {
  const raw = failure instanceof Error && failure.cause !== undefined ? failure.cause : failure;
  const said = errorText(raw);
  return said === safeFailureLine(rawLine(raw)) ? null : said;
}

function rawLine(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return typeof error === 'string' ? error : JSON.stringify(error);
}

export function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return messageForUser(error);
  return messageForUser(typeof error === 'string' ? error : JSON.stringify(error));
}
