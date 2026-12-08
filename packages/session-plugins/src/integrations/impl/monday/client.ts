import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { fetchGraphql } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import { toMondayIntegrationError } from './error';
import {
  MONDAY_VIEWER_QUERY,
  type MondayCredentials,
  mondayCredentialsSchema,
  type MondayVerifiedConnection,
  type MondayViewerQuery,
} from './types';

export function readMondayCredentials(
  credentials: IntegrationCredentials
): Result<MondayCredentials, IntegrationError> {
  return parseCredentials(mondayCredentialsSchema, credentials);
}

const MONDAY_API_URL = 'https://api.monday.com/v2';
/** The API version Monday's SDK pinned (14.0.0); the response shapes read here are from it. */
const MONDAY_API_VERSION = '2026-01';

/** One GraphQL request to Monday's API. A GraphQL `errors` answer throws with Monday's first message. */
export function mondayRequest<T>(
  credentials: MondayCredentials,
  query: string,
  variables?: Record<string, unknown>
): Promise<T> {
  return fetchGraphql<T>(MONDAY_API_URL, { Authorization: credentials.apiToken, 'API-Version': MONDAY_API_VERSION }, query, variables);
}

export async function verifyMondayCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<MondayVerifiedConnection, IntegrationError>> {
  const credentials = readMondayCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);

  try {
    const data = await mondayRequest<MondayViewerQuery>(credentials.data, MONDAY_VIEWER_QUERY);
    const me = data.me;
    return ok({
      displayName: me?.account?.name ?? me?.name,
      displayDetail:
        me?.account?.name && me.name && me.account.name !== me.name ? me.name : undefined,
      credentials: credentials.data,
    });
  } catch (error) {
    return err(toMondayIntegrationError(error, 'Failed to validate Monday.com token.'));
  }
}
