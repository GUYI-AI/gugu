import { accessTokenExpiresSoon, mcpOAuthCredentialsSchema, type McpOAuthCredentials } from '@gugu/session-plugins/integrations';
import { refreshMcpCredentials, McpReauthorizationRequiredError } from '@main/core/integrations/mcp-oauth-flow';
import { encryptedAppSecretsStore } from '@main/core/secrets/encrypted-app-secrets-store';
import { unreadableAsNone } from '../../../../foundation/secrets/secret-unreadable';

// The tokens of the connectors signed in on the web, one record per library entry, sealed like every app secret.

const secretKey = (name: string) => `mcp-library-oauth:${name}`;

export async function saveSignIn(name: string, credentials: McpOAuthCredentials): Promise<void> {
  await encryptedAppSecretsStore.setSecret(secretKey(name), JSON.stringify(credentials));
}

export async function forgetSignIn(name: string): Promise<void> {
  await encryptedAppSecretsStore.deleteSecret(secretKey(name));
}

async function readSignIn(name: string, url: string): Promise<McpOAuthCredentials> {
  const stored = await encryptedAppSecretsStore.getSecret(secretKey(name)).catch(unreadableAsNone);
  const parsed = stored ? mcpOAuthCredentialsSchema.safeParse(JSON.parse(stored)) : null;
  // Tokens go only to the address they were given for.
  if (!parsed?.success || parsed.data.serverUrl !== url) throw new McpReauthorizationRequiredError();
  return parsed.data;
}

const refreshing = new Map<string, Promise<McpOAuthCredentials>>();

const bearer = (credentials: McpOAuthCredentials) => `Bearer ${credentials.tokens.access_token}`;

/**
 * The `Authorization` value for a signed-in entry, renewed first when it is about to run out or is the one the other
 * side just turned away (`rejected`). Never opens a page: a sign-in that cannot be renewed throws
 * `McpReauthorizationRequiredError`.
 */
export async function signInHeader(name: string, url: string, rejected?: string): Promise<string> {
  const current = await readSignIn(name, url);
  if (bearer(current) !== rejected && !accessTokenExpiresSoon(current)) return bearer(current);
  // Providers may rotate the refresh token on use: two callers must share one renewal.
  let pending = refreshing.get(name);
  if (!pending) {
    pending = (async () => {
      const next = await refreshMcpCredentials(current);
      // Removing the connector, or signing in again, wins over a renewal that was under way.
      if ((await readSignIn(name, url)).obtainedAt !== current.obtainedAt) return readSignIn(name, url);
      await saveSignIn(name, next);
      return next;
    })().finally(() => refreshing.delete(name));
    refreshing.set(name, pending);
  }
  return bearer(await pending);
}
