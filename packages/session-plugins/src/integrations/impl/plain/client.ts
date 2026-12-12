import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { fetchGraphql } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import { toPlainIntegrationError } from './error';
import {
  type PlainCredentials,
  plainCredentialsSchema,
  type PlainVerifiedConnection,
} from './types';

const PLAIN_API_URL = 'https://core-api.uk.plain.com/graphql/v1';

export function readPlainCredentials(
  credentials: IntegrationCredentials
): Result<PlainCredentials, IntegrationError> {
  return parseCredentials(plainCredentialsSchema, credentials);
}

/** One GraphQL request to Plain's API. A GraphQL `errors` answer throws with Plain's messages joined. */
export function plainRequest<T>(
  credentials: PlainCredentials,
  query: string,
  variables?: Record<string, unknown>
): Promise<T> {
  return fetchGraphql<T>(PLAIN_API_URL, { Authorization: `Bearer ${credentials.apiKey}` }, query, variables);
}

export async function verifyPlainCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<PlainVerifiedConnection, IntegrationError>> {
  const credentials = readPlainCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);

  try {
    await plainRequest(credentials.data, 'query Threads($first: Int) { threads(first: $first) { edges { node { id } } } }', {
      first: 1,
    });
    return ok({
      credentials: credentials.data,
    });
  } catch (error) {
    return err(toPlainIntegrationError(error, 'Failed to validate Plain API key.'));
  }
}
