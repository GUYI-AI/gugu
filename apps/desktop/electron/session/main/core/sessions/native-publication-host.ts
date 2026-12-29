import { onNativePublicationQueued, pendingNativePublications, readNativePublication, rememberNativePublicationRefusal, saveNativePublication, type NativePublication, type NativePublicationContext, nativePublicationInputId } from './native-publication-journal';
import { events } from '@main/lib/events';
import { nativePersonalPublicationChannel } from '@shared/core/sessions/sessionEvents';
import type { TimelineAfterResult } from '@gugu/session-core/session-record/contract';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';

type NativePublicationState = { sessionId: string; failures: string[] };
const stateListeners = new Set<(state: NativePublicationState) => void>();
export function onNativePublicationState(listener: (state: NativePublicationState) => void): () => void {
  stateListeners.add(listener);
  return () => { stateListeners.delete(listener); };
}

let currentHost: { failures(sessionId: string): string[]; context(sessionId: string): Promise<NativePublicationContext | null>; refreshFailure(id: string): void } | null = null;
export function nativePublicationAliasesChanged(id: string): void {
  currentHost?.refreshFailure(id);
}
export const nativePublicationFailures = (sessionId: string): string[] => currentHost?.failures(sessionId) ?? [];
export function nativePublicationResult(sessionId: string, result: TimelineAfterResult): TimelineAfterResult {
  const failures = nativePublicationFailures(sessionId);
  return result.ok ? { ...result, batch: { ...result.batch, nativePublicationFailures: failures } }
    : { ...result, snapshot: { ...result.snapshot, nativePublicationFailures: failures } };
}
export async function nativePublicationContext(sessionId: string, requireOwner = false): Promise<NativePublicationContext | null> {
  const host = currentHost;
  const context = await host?.context(sessionId) ?? null;
  if (requireOwner && host && !context) throw new Error('Native publication owner is not authenticated');
  return context;
}

/** Task-page session-direct inputs are personal too; background deliveries never borrow that identity. */
export async function nativePersonalInputContext(input: {
  sessionId: string; text: string; kind?: 'ordinary' | 'session-direct';
  delivery?: { origin?: string }; sourceInput?: unknown;
}): Promise<NativePublicationContext | null> {
  const manual = input.delivery?.origin === 'manual' || input.sourceInput !== undefined;
  return !readDeliveryEnvelope(input.text) && (manual || input.kind !== 'session-direct' && !input.delivery?.origin)
    ? nativePublicationContext(input.sessionId) : null;
}

/** The record is frozen to a device or an agent that this session no longer has here. */
class BindingChanged extends Error {
  constructor() { super('Native publication binding changed'); }
}

/** Startup drains only explicit durable live admissions, never scans transcripts or activity previews. */
export function startNativeConversationPublicationHost(deps: {
  context(sessionId: string): Promise<NativePublicationContext | null>;
  address(entry: NativePublication): Promise<{ chatId: string; agentUserId: string }>;
  publish(entry: NativePublication & { chatId: string; agentUserId: string }): Promise<{ accountRevision: string; already: boolean }>;
  failed(error: unknown): void;
}) {
  if (currentHost) throw new Error('Native conversation publication host is already running');
  const denied = new Map<string, { sessionId: string; ids: string[] }>();
  const blocked = new Set<string>();
  let identityGeneration = 0;
  const failures = (sessionId: string) => [...denied.values()].filter(entry => entry.sessionId === sessionId)
    .flatMap(entry => entry.ids);
  const changed = (sessionId: string) => {
    const state = { sessionId, failures: failures(sessionId) };
    for (const listener of stateListeners) listener(state);
  };
  const rememberFailure = (entry: NativePublication) => {
    if (entry.ack) return;
    const ids = [...new Set([entry.id, ...nativePublicationInputId(entry.id), ...(entry.messageAliases ?? [])])];
    denied.set(entry.id, { sessionId: entry.sessionId, ids });
    changed(entry.sessionId);
  };
  const host = { ...deps, failures, refreshFailure(id: string) {
    if (denied.has(id)) rememberFailure(readNativePublication(id));
  } };
  currentHost = host;
  let stopped = false, requested = false;
  let restoreFailures = true;
  let running: Promise<void> | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const reported = new Set<string>();
  const publishEntry = async (original: NativePublication) => {
    const context = await deps.context(original.sessionId);
    if (!context || context.ownerUserId !== original.ownerUserId) return;
    if (context.deviceId !== original.deviceId || original.agentUserId && context.agentUserId !== original.agentUserId) throw new BindingChanged();
    const address = original.chatId && original.agentUserId
      ? { chatId: original.chatId, agentUserId: original.agentUserId } : await deps.address(original);
    if (stopped) return;
    const entry = { ...original, ...address };
    // Freeze the complete destination before an uncertain HTTP attempt, including after a crash.
    saveNativePublication(entry);
    const ack = await deps.publish(entry);
    if (!/^(0|[1-9][0-9]*)$/.test(ack.accountRevision) || typeof ack.already !== 'boolean') throw new Error('Invalid native publication receipt');
    saveNativePublication({ ...entry, ack });
    events.emit(nativePersonalPublicationChannel, { accountId: entry.ownerUserId, revision: ack.accountRevision });
    reported.delete(entry.id);
    if (denied.delete(entry.id)) changed(entry.sessionId);
  };
  const flush = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) return running;
    clearTimeout(retry);
    running = (async () => {
      do {
        requested = false;
        const entries = pendingNativePublications();
        if (restoreFailures) {
          restoreFailures = false;
          // Restore all refusals before a restart attempt can wait on a receipt.
          for (const entry of entries) if (entry.refused) rememberFailure(entry);
        }
        for (const original of entries) {
          if (stopped) break;
          if (blocked.has(original.id)) continue;
          const generation = identityGeneration;
          try {
            await publishEntry(original);
          } catch (error) {
            const refusal = (error as { cause?: { code?: string; message?: string } } | null)?.cause;
            const refused = refusal?.code === '42501' && refusal.message === 'native_conversation_publication_denied';
            // Neither answer changes by asking again, so no timer retries it: the record is kept, and tried once more
            // by an identity notification or a restart.
            if ((refused || error instanceof BindingChanged) && generation === identityGeneration) blocked.add(original.id);
            if (refused) rememberFailure(rememberNativePublicationRefusal(original.id));
            if (!reported.has(original.id)) { reported.add(original.id); deps.failed(error); }
          }
        }
      } while (requested && !stopped);
    })().finally(() => {
      running = null;
      if (!stopped && pendingNativePublications().some(entry => !blocked.has(entry.id))) { retry = setTimeout(kick, 15_000); retry.unref(); }
    });
    return running;
  };
  const kick = () => { requested = true; void flush().catch(deps.failed); };
  const unlisten = onNativePublicationQueued(kick);
  kick();
  // A new token for the same account retries what failed on the old one, never what is blocked (#4443): only a different
  // account, or a sign-out and back, earns a blocked entry its next attempt.
  return { flush, identityChanged() { identityGeneration++; blocked.clear(); kick(); }, authRefreshed: kick, dispose() { stopped = true; clearTimeout(retry); unlisten(); if (currentHost === host) currentHost = null; } };
}
