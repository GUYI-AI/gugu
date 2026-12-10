import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { toIntegrationError } from '../../helpers/error';
import { fetchJson, type JsonRequest } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import {
  type ForgejoCredentials,
  forgejoCredentialsSchema,
  type ForgejoUser,
  type ForgejoVerifiedConnection,
} from './types';

export function readForgejoCredentials(
  credentials: IntegrationCredentials
): Result<ForgejoCredentials, IntegrationError> {
  return parseCredentials(forgejoCredentialsSchema, credentials);
}

/** GET `path` under the instance's REST API (`<instanceUrl>/api/v1`), authenticated by the API token. */
export function forgejoGet<T>(
  credentials: ForgejoCredentials,
  path: string,
  query?: JsonRequest['query']
): Promise<T> {
  return fetchJson<T>(`${credentials.instanceUrl}/api/v1${path}`, {
    headers: { Authorization: `token ${credentials.apiToken}` },
    query,
  });
}

export async function verifyForgejoCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<ForgejoVerifiedConnection, IntegrationError>> {
  const credentials = readForgejoCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);

  try {
    const user = await forgejoGet<ForgejoUser>(credentials.data, '/user');
    const username = user.login;
    const displayName = user.full_name;

    const host = new URL(credentials.data.instanceUrl).host;
    const displayDetail =
      username && displayName && username !== displayName ? `@${username} (${host})` : host;

    return ok({
      displayName,
      displayDetail,
      credentials: credentials.data,
    });
  } catch (error) {
    return err(toIntegrationError(error, 'Forgejo'));
  }
}
