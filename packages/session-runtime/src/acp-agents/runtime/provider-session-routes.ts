export class ProviderSessionRoutes {
  private readonly routes = new Map<string, Map<string, string>>();
  private readonly loadingSessions = new Map<string, Set<string>>();

  resolveSessionForProviderSession(processKey: string, acpSessionId: string): string | null {
    const route = this.routes.get(processKey)?.get(acpSessionId);
    if (route) return route;
    const loading = this.loadingSessions.get(processKey);
    const pending = loading?.values().next().value;
    if (!pending) return null;
    this.registerRoute(processKey, acpSessionId, pending);
    return pending;
  }

  registerRoute(processKey: string, acpSessionId: string, sessionId: string): void {
    let byProviderSession = this.routes.get(processKey);
    if (!byProviderSession) {
      byProviderSession = new Map();
      this.routes.set(processKey, byProviderSession);
    }
    byProviderSession.set(acpSessionId, sessionId);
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
    let loading = this.loadingSessions.get(processKey);
    if (!loading) {
      loading = new Set();
      this.loadingSessions.set(processKey, loading);
    }
    loading.add(sessionId);
  }

  removeLoading(processKey: string, sessionId: string): void {
    const loading = this.loadingSessions.get(processKey);
    if (!loading) return;
    loading.delete(sessionId);
    if (loading.size === 0) this.loadingSessions.delete(processKey);
  }
}
