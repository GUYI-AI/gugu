import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { toIntegrationError } from '../../helpers/error';
import { fetchJson, type JsonRequest } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import {
  type AsanaCredentials,
  asanaCredentialsSchema,
  type AsanaResponse,
  type AsanaUser,
  type AsanaVerifiedConnection,
} from './types';

export const USER_OPT_FIELDS = 'gid,name,workspaces.gid,workspaces.name';

export function readAsanaCredentials(
  credentials: IntegrationCredentials
): Result<AsanaCredentials, IntegrationError> {
  return parseCredentials(asanaCredentialsSchema, credentials);
}

const ASANA_API_BASE_URL = 'https://app.asana.com/api/1.0';

/** GET `path` under Asana's REST API, authenticated by the personal access token. */
export function asanaGet<T>(
  credentials: AsanaCredentials,
  path: string,
  query?: JsonRequest['query']
): Promise<AsanaResponse<T>> {
  return fetchJson<AsanaResponse<T>>(`${ASANA_API_BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${credentials.accessToken}` },
    query,
  });
}

export async function verifyAsanaCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<AsanaVerifiedConnection, IntegrationError>> {
  const credentials = readAsanaCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);

  try {
    const response = await asanaGet<AsanaUser>(credentials.data, '/users/me', {
      opt_fields: USER_OPT_FIELDS,
    });
    const user = response.data;
    if (!user)
      return err({
        type: 'generic',
        message: 'Unexpected Asana user response',
      });
    const workspace = user.workspaces?.[0];
    const displayName = workspace?.name ?? user.name;
    const displayDetail =
      workspace?.name && user.name && workspace.name !== user.name ? user.name : undefined;
    return ok({
      displayName,
      displayDetail,
      credentials: {
        accessToken: credentials.data.accessToken,
      },
    });
  } catch (error) {
    return err(toIntegrationError(error, 'Asana'));
  }
}
