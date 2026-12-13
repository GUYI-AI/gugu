import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { toIntegrationError } from '../../helpers/error';
import { fetchJson, type JsonRequest } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import {
  type JiraCredentials,
  jiraCredentialsSchema,
  type JiraUser,
  type JiraVerifiedConnection,
} from './types';

export function readJiraCredentials(
  credentials: IntegrationCredentials
): Result<JiraCredentials, IntegrationError> {
  return parseCredentials(jiraCredentialsSchema, credentials);
}

/** A request to Jira Cloud's REST API (`<siteUrl>/rest/api/3`), with basic auth from the email and API token. */
export function jiraRequest<T>(
  credentials: JiraCredentials,
  path: string,
  request: Omit<JsonRequest, 'headers'> = {}
): Promise<T> {
  const login = new TextEncoder().encode(`${credentials.email}:${credentials.apiToken}`);
  return fetchJson<T>(`${credentials.siteUrl}/rest/api/3${path}`, {
    ...request,
    headers: { Authorization: `Basic ${btoa(String.fromCharCode(...login))}` },
  });
}

export async function verifyJiraCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<JiraVerifiedConnection, IntegrationError>> {
  const credentials = readJiraCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);

  try {
    const user = await jiraRequest<JiraUser>(credentials.data, '/myself');
    return ok({
      displayName: user.displayName,
      displayDetail: `${credentials.data.email} (${new URL(credentials.data.siteUrl).host})`,
      credentials: credentials.data,
    });
  } catch (error) {
    return err(toIntegrationError(error, 'Jira'));
  }
}
