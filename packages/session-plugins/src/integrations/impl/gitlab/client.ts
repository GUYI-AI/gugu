import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { toIntegrationError } from '../../helpers/error';
import { fetchJson, type JsonRequest } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import {
  type GitLabCredentials,
  gitLabCredentialsSchema,
  type GitLabUser,
  type GitLabVerifiedConnection,
} from './types';

export function readGitLabCredentials(
  credentials: IntegrationCredentials
): Result<GitLabCredentials, IntegrationError> {
  return parseCredentials(gitLabCredentialsSchema, credentials);
}

/** GET `path` under the instance's REST API (`<instanceUrl>/api/v4`), authenticated by the access token. */
export function gitLabGet<T>(
  credentials: GitLabCredentials,
  path: string,
  query?: JsonRequest['query']
): Promise<T> {
  return fetchJson<T>(`${credentials.instanceUrl}/api/v4${path}`, {
    headers: { 'PRIVATE-TOKEN': credentials.apiToken },
    query,
  });
}

export async function verifyGitLabCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<GitLabVerifiedConnection, IntegrationError>> {
  const credentials = readGitLabCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);

  try {
    const user = await gitLabGet<GitLabUser>(credentials.data, '/user');
    const username = user.username;
    const displayName = user.name;

    const host = new URL(credentials.data.instanceUrl).host;
    const displayDetail =
      username && displayName && username !== displayName ? `@${username} (${host})` : host;

    return ok({
      displayName,
      displayDetail,
      credentials: credentials.data,
    });
  } catch (error) {
    return err(toIntegrationError(error, 'GitLab'));
  }
}
