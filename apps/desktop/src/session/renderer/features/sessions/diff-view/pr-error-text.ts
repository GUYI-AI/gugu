import { translateSessionMessage } from '@renderer/localization/locale-store';
import { type PullRequestError, pullRequestErrorMessage } from '@shared/core/pull-requests/pull-requests';

/** A pull request failure as the person reads it. */
export function prErrorText(error: PullRequestError): string {
  if (error.type === 'github_token_missing') return translateSessionMessage('pr.signInExpired', { login: error.login });
  if (error.type === 'github_account_not_found') return translateSessionMessage('pr.accountRemoved');
  return pullRequestErrorMessage(error);
}
