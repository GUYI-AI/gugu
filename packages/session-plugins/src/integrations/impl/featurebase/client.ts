import { err, ok, type Result } from '@gugu/session-shared';
import { parseCredentials } from '../../helpers/credentials';
import { toIntegrationError } from '../../helpers/error';
import { fetchJson } from '../../helpers/http';
import type { IntegrationCredentials } from '../../host';
import type { IntegrationError } from '../../types';
import {
  type FeaturebaseCredentials,
  featurebaseCredentialsSchema,
  type FeaturebasePostList,
  type FeaturebaseVerifiedConnection,
} from './types';

const FEATUREBASE_API_URL = 'https://do.featurebase.app';
const FEATUREBASE_API_VERSION = '2026-01-01.nova';

export function readFeaturebaseCredentials(
  credentials: IntegrationCredentials
): Result<FeaturebaseCredentials, IntegrationError> {
  return parseCredentials(featurebaseCredentialsSchema, credentials);
}

/** One page of posts (`GET /v2/posts`), authenticated by the API key. */
export function listFeaturebasePosts(
  credentials: FeaturebaseCredentials,
  query: { limit: number; sortBy?: 'recent'; sortOrder?: 'desc'; q?: string }
): Promise<FeaturebasePostList> {
  return fetchJson<FeaturebasePostList>(`${FEATUREBASE_API_URL}/v2/posts`, {
    headers: {
      Authorization: `Bearer ${credentials.apiKey}`,
      'Featurebase-Version': FEATUREBASE_API_VERSION,
    },
    query,
  });
}

export async function verifyFeaturebaseCredentials(
  rawCredentials: IntegrationCredentials
): Promise<Result<FeaturebaseVerifiedConnection, IntegrationError>> {
  const credentials = readFeaturebaseCredentials(rawCredentials);
  if (!credentials.success) return err(credentials.error);

  try {
    await listFeaturebasePosts(credentials.data, { limit: 1 });
    return ok({
      credentials: {
        apiKey: credentials.data.apiKey,
      },
    });
  } catch (error) {
    return err(toIntegrationError(error, 'Featurebase'));
  }
}
