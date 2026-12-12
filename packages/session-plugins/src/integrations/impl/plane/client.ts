import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { toIntegrationError } from '../../helpers/error';
import { fetchJson, type JsonRequest } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import {
  type PlaneCredentials,
  planeCredentialsSchema,
  type PlaneUser,
  type PlaneVerifiedConnection,
} from './types';

export function readPlaneCredentials(
  credentials: IntegrationCredentials
): Result<PlaneCredentials, IntegrationError> {
  return parseCredentials(planeCredentialsSchema, credentials);
}

/** GET `path` under the workspace's API (`<apiBaseUrl>/api/v1`), authenticated by the API key. */
export function planeGet<T>(
  credentials: PlaneCredentials,
  path: string,
  query?: JsonRequest['query']
): Promise<T> {
  return fetchJson<T>(`${credentials.apiBaseUrl}/api/v1${path}`, {
    headers: { 'X-API-Key': credentials.apiKey },
    query,
  });
}

export async function verifyPlaneCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<PlaneVerifiedConnection, IntegrationError>> {
  const credentials = readPlaneCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);

  const { workspaceSlug, apiBaseUrl } = credentials.data;
  try {
    const user = await planeGet<PlaneUser>(credentials.data, '/users/me/');
    await planeGet(credentials.data, `/workspaces/${encodeURIComponent(workspaceSlug)}/projects/`, { limit: 1 });

    const fullName = [user.first_name?.trim(), user.last_name?.trim()].filter(Boolean).join(' ');
    return ok({
      displayName: user.display_name?.trim() || fullName || user.email?.trim() || undefined,
      displayDetail: `${workspaceSlug} on ${new URL(apiBaseUrl).host}`,
      credentials: credentials.data,
    });
  } catch (error) {
    return err(toIntegrationError(error, 'Plane'));
  }
}
