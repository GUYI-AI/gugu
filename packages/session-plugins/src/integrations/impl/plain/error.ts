import { EgressError } from '@gugu/core/shared/egress';
import { IntegrationHttpError } from '../../helpers/http';
import type { IntegrationError } from '../../types';

export function toPlainIntegrationError(
  error: unknown,
  fallback = 'Plain request failed.'
): IntegrationError {
  if (error instanceof IntegrationHttpError) {
    if (error.status === 401) {
      return { type: 'auth_failed', message: 'Plain authentication failed. Check your API key.' };
    }
    if (error.status === 403) {
      return {
        type: 'auth_failed',
        message: 'Plain API key was accepted but is missing required permissions.',
      };
    }
    if (error.status === 429) {
      return { type: 'rate_limited', message: 'Plain API rate limit exceeded. Please try again shortly.' };
    }
    return {
      type: 'host_unreachable',
      message: 'Plain API is temporarily unavailable. Please try again.',
    };
  }

  if (error instanceof EgressError) {
    return { type: 'host_unreachable', message: 'Unable to reach Plain. Check your network connection.' };
  }

  if (error instanceof Error) {
    return { type: 'generic', message: error.message || fallback };
  }

  return { type: 'generic', message: fallback };
}
