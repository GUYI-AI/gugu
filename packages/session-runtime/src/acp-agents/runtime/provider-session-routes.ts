import type { NormalizedEvent } from '@gugu/session-core/acp';
import type { AcpConnectionContext } from '../connection/source';
import type { SessionRecord } from './session-manager-record';

export class ProviderSessionRoutes {
  private readonly routes = new Map<string, Map<string, string>>();
  private readonly loadingSessions = new Map<string, Set<string>>();

  // A new/fork RPC has no routable id yet. Keep the original wire-stamped events,
  // scoped to this process instance, until its reply identifies the matching stream.
  private readonly opening = new WeakMap<AcpConnectionContext['process'], Map<string, NormalizedEvent[]>>();

  beginOpening({ process }: AcpConnectionContext): void {
    this.opening.set(process, new Map());
  }

  endOpening({ process }: AcpConnectionContext): void {
    this.opening.delete(process);
  }

  holdConfig({ process }: AcpConnectionContext, id: string, event: NormalizedEvent): boolean {
    const pending = this.opening.get(process);
    if (!pending || (event.kind !== 'config' && event.kind !== 'modes_state' && event.kind !== 'mode_selected')) return false;
    const updates = pending.get(id);
    if (updates) updates.push(event);
    else pending.set(id, [event]);
    return true;
  }

  registerOpening(connection: AcpConnectionContext, id: string, record: SessionRecord): void {
    record.cell.setAcpSessionId(id);
    this.registerRoute(connection.key, id, record.input.sessionId);
    const updates = this.opening.get(connection.process)?.get(id);
    this.endOpening(connection);
    for (const update of updates ?? []) record.cell.push(update);
  }

  resolveSessionForProviderSession(processKey: string, acpSessionId: string): string | null {
    const route = this.routes.get(processKey)?.get(acpSessionId);
    if (route) return route;
    const pending = this.loadingSessions.get(processKey)?.values().next().value;
    if (!pending) return null;
    this.registerRoute(processKey, acpSessionId, pending);
    return pending;
  }

  registerRoute(processKey: string, acpSessionId: string, sessionId: string): void {
    const byProviderSession = this.routes.get(processKey);
    if (byProviderSession) byProviderSession.set(acpSessionId, sessionId);
    else this.routes.set(processKey, new Map([[acpSessionId, sessionId]]));
  }

  unregisterRoutes(processKey: string, sessionId: string): void {
    const bySession = this.routes.get(processKey);
    if (!bySession) return;
    for (const [providerSessionId, mappedSessionId] of bySession) {
      if (mappedSessionId === sessionId) bySession.delete(providerSessionId);
    }
    if (bySession.size === 0) this.routes.delete(processKey);
  }

  addLoading(processKey: string, sessionId: string): void {
    const loading = this.loadingSessions.get(processKey);
    if (loading) loading.add(sessionId);
    else this.loadingSessions.set(processKey, new Set([sessionId]));
  }

  removeLoading(processKey: string, sessionId: string): void {
    const loading = this.loadingSessions.get(processKey);
    if (!loading) return;
    loading.delete(sessionId);
    if (loading.size === 0) this.loadingSessions.delete(processKey);
  }
}
