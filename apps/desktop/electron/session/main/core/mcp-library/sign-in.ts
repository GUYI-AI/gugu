import { accessTokenExpiresSoon, mcpOAuthCredentialsSchema, type McpOAuthCredentials } from '@gugu/session-plugins/integrations';
import { McpReauthorizationRequiredError } from '@main/core/integrations/mcp-oauth-flow';
import { renewSignIn, signInInUse } from '@main/core/integrations/renew-sign-in';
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

const bearer = (credentials: McpOAuthCredentials) => `Bearer ${credentials.tokens.access_token}`;

/**
 * The `Authorization` value for a signed-in entry, renewed first when it is about to run out or is the one the other
 * side just turned away (`rejected`). Never opens a page: a sign-in that cannot be renewed throws
 * `McpReauthorizationRequiredError`.
 */
export async function signInHeader(name: string, url: string, rejected?: string): Promise<string> {
  const key = secretKey(name), current = signInInUse(key, await readSignIn(name, url));
  if (bearer(current) !== rejected && !accessTokenExpiresSoon(current)) return bearer(current);
  const renewed = await renewSignIn(key, async () => {
    const stored = await readSignIn(name, url);
    return {
      credentials: stored,
      replace: async (next) => {
        const now = await readSignIn(name, url).catch((error: unknown) => { if (error instanceof McpReauthorizationRequiredError) return null; throw error; });
        if (now?.obtainedAt !== stored.obtainedAt) return false;
        await saveSignIn(name, next);
        return true;
      },
    };
  });
  return bearer(renewed!);
}
