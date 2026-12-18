// Importers need the host lifetime without initializing the application scope or its logger.
const shutdown = new AbortController();
export const appShutdownSignal = shutdown.signal;

export function abortAppWork(): void {
  shutdown.abort(new DOMException('Application is closing', 'AbortError'));
}
