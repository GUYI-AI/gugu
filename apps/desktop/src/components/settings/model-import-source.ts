import type { CustomModelConnection } from '@gugu/session-core/models/custom-model';

export function modelImportSource(connection: CustomModelConnection): 'claude' | 'codex' | null {
  const source = connection.discovered?.source;
  return source === 'claude-settings' ? 'claude' : source ? 'codex' : null;
}

/** Pending previews may reference an environment variable that this host cannot read. */
export function modelKeyAvailable(connection: CustomModelConnection | undefined): boolean {
  return Boolean(connection?.keySaved || (connection?.pendingImport && connection.discovered?.keyAvailable !== false));
}

export function modelImportOrigin(connection: CustomModelConnection) {
  const source = connection.discovered?.source;
  return { source: source === 'claude-settings' ? 'Claude Code' : 'Codex',
    file: source === 'claude-settings' ? 'settings.json' : source === 'codex-auth' ? 'auth.json' : source === 'shell-env' ? 'OPENAI_API_KEY' : 'config.toml' };
}
