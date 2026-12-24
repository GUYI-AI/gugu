import { translateSessionMessage } from '@renderer/localization/locale-store';
import { type PullRequestError, pullRequestErrorMessage } from '@shared/core/pull-requests/pull-requests';

/** A pull request failure as the person reads it. */
export function prErrorText(error: PullRequestError): string {
  return error.type === 'github_token_missing'
    ? translateSessionMessage('pr.signInExpired', { login: error.login })
    : pullRequestErrorMessage(error);
}
