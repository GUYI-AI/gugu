/**
 * 每一家适配器的读数(`AgentAdapterStatus`)的唯一存放处。解析器(`paired-adapter.ts`)写,agent 管理读:
 * 列表、单查、管理页 payload、状态推送都经 `withAdapterStatus` 带上同一格,❌ 各自再算一份。
 * 只在内存里:盘上的 `acp-bridges/` 缓存才是记录,重启后由下一次探针重新读出。
 */
import type { AgentAdapterStatus } from '@shared/core/agents/agent-payload';

const statuses = new Map<string, AgentAdapterStatus>();
const listeners = new Set<(providerId: string) => void>();

function changed(providerId: string): void {
  for (const listener of listeners) listener(providerId);
}

export function reportAdapterStatus(providerId: string, status: AgentAdapterStatus): void {
  const previous = statuses.get(providerId);
  if (previous && JSON.stringify(previous) === JSON.stringify(status)) return;
  statuses.set(providerId, status);
  changed(providerId);
}

/** 这一家已经没有可配的 CLI:读数撤掉。 */
export function clearAdapterStatus(providerId: string): void {
  if (statuses.delete(providerId)) changed(providerId);
}

/** 这一家适配器的读数;没有配对适配器、或还没探到它的 CLI = undefined。 */
export function hostAdapterStatus(providerId: string): AgentAdapterStatus | undefined {
  return statuses.get(providerId);
}

/** 带上这一家适配器那一格。 */
export function withAdapterStatus<T extends { id: string }>(status: T): T & { adapter?: AgentAdapterStatus } {
  const adapter = statuses.get(status.id);
  return adapter ? { ...status, adapter } : status;
}

/** 某一家的适配器读数变了。 */
export function onHostAdapterStatusChanged(listener: (providerId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
