import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { toIntegrationError } from '../../helpers/error';
import { fetchJson, type JsonRequest } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import {
  type TrelloCredentials,
  trelloCredentialsSchema,
  type TrelloMember,
  type TrelloVerifiedConnection,
} from './types';

export function readTrelloCredentials(
  credentials: IntegrationCredentials
): Result<TrelloCredentials, IntegrationError> {
  return parseCredentials(trelloCredentialsSchema, credentials);
}

/** GET `path` under Trello's REST API, authenticated by the key and token query parameters. */
export function trelloGet<T>(
  credentials: TrelloCredentials,
  path: string,
  query?: JsonRequest['query']
): Promise<T> {
  return fetchJson<T>(`https://api.trello.com/1${path}`, {
    query: { ...query, key: credentials.apiKey, token: credentials.apiToken },
  });
}

export async function verifyTrelloCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<TrelloVerifiedConnection, IntegrationError>> {
  const credentials = readTrelloCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);
  try {
    const me = await trelloGet<TrelloMember>(credentials.data, '/members/me', {
      fields: 'fullName,username',
    });
    return ok({
      displayName: me.fullName ?? me.username,
      displayDetail:
        me.fullName && me.username && me.fullName !== me.username ? `@${me.username}` : undefined,
      credentials: {
        apiKey: credentials.data.apiKey,
        apiToken: credentials.data.apiToken,
      },
    });
  } catch (error) {
    return err(toIntegrationError(error, 'Trello'));
  }
}
