import { EgressError } from '@gugu/core/shared/egress';
import type { IntegrationError } from '../types';
import { hasKnownNetworkErrorCode } from './hosted-instance';

export function toIntegrationError(
  error: unknown,
  provider: string,
  fallback = `${provider} request failed.`
): IntegrationError {
  const status = getHttpStatus(error);

  if (status === 401) {
    return {
      type: 'auth_failed',
      message: `${provider} authentication failed. Check your credentials.`,
    };
  }

  if (status === 403) {
    return {
      type: 'auth_failed',
      message: `${provider} credentials were accepted but are missing required permissions.`,
    };
  }

  if (status === 404) {
    return {
      type: 'not_found_or_no_access',
      message: `${provider} resource was not found or you do not have access.`,
    };
  }

  if (status === 429) {
    return {
      type: 'rate_limited',
      message: `${provider} API rate limit exceeded. Please try again shortly.`,
    };
  }

  if (typeof status === 'number' && status >= 500) {
    return {
      type: 'host_unreachable',
      message: `${provider} API is temporarily unavailable. Please try again.`,
    };
  }

  if (error instanceof EgressError || hasKnownNetworkErrorCode(error)) {
    return {
      type: 'host_unreachable',
      message: `Unable to reach ${provider}. Check your URL and network connection.`,
    };
  }

  if (error instanceof Error && error.message) {
    return { type: 'generic', message: error.message };
  }

  return { type: 'generic', message: fallback };
}

/** `status` as `IntegrationHttpError` and Octokit's `RequestError` carry it. */
function getHttpStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}
