/**
 * `agy acp` 1.5.x reports a turn it could not run (Google RPC / HTTP / executor errors, quota, account
 * verification) as a standalone `\n<warning sign> ...\n` reply chunk and then ends the turn normally.
 *
 * Ported from Orca (https://github.com/stablyai/orca, MIT, Copyright (c) Stably AI):
 * src/main/acp/acp-dialects/antigravity-executor-error.ts, antigravity-quota-notice.ts and
 * src/shared/agent-accounts/antigravity/antigravity-account-verification.ts at 358a834c. The patterns are kept
 * as Orca wrote them; the warning sign stays escaped.
 */
const MAX_PARSED_LENGTH = 16_384;
const KEY_REASON = /\breason:API_KEY_[A-Z_]+/;
const VERIFICATION_REASON = /\breason:VALIDATION_REQUIRED\b|"reason"[ \t]*:[ \t]*"VALIDATION_REQUIRED"/;
const PERMISSION_DENIED_SIGNAL = /\bPERMISSION_DENIED\b|\(403\)|\bError 403\b|\bcode 403\b/;
const EXECUTOR_API_ERROR =
  /^(⚠ agent executor error: [^\n]*?Error (\d{3}), Message: ([^\n]*?)), Status: ([A-Z_]+)(?:, Details: ([^\n]*))?$/;
// A blank-line paragraph break means assistant prose that merely starts with a quoted warning.
const BLANK_LINE = /\r?\n[ \t]*\r?\n/;
const GOOGLE_RPC_STATUS_ERROR =
  /^⚠ (?:CANCELLED|UNKNOWN|INVALID_ARGUMENT|DEADLINE_EXCEEDED|NOT_FOUND|ALREADY_EXISTS|PERMISSION_DENIED|RESOURCE_EXHAUSTED|FAILED_PRECONDITION|ABORTED|OUT_OF_RANGE|UNIMPLEMENTED|INTERNAL|UNAVAILABLE|DATA_LOSS|UNAUTHENTICATED) \(code (?:[45]\d{2}|[1-9]|1[0-6])\)(?::(?: |$|\r?\n)|$)/;
const EXECUTOR_OR_REQUEST_ERROR =
  /^⚠ (?:(?:agent executor error|failed to construct executor|request failed \(code [45]\d{2}\)|request failed with status [45]\d{2}):(?: |$|\r?\n)|request failed with empty body \(code [45]\d{2}\)$)/;
// agy's last words after its retries on a dropped stream run out.
const NETWORK_ISSUE_NOTICE = '⚠ There was a network issue connecting to the server, please try again.';
const QUOTA_NOTICE_LEAD = /^⚠ (?:Individual quota reached|You have exhausted your (?:quota|capacity) on this model)\b/;
const MAX_QUOTA_NOTICE_LENGTH = 2_048;
const VERIFICATION_NOTICE = /^⚠[︎️]?[ \t]+Verification Required$/;
const MAX_VERIFICATION_NOTICE_LENGTH = 256;
const VERIFICATION_REQUIRED = 'Google asks you to verify this account (Verification Required): https://support.google.com/accounts/answer/15437069';

function unwrapWarningFrame(text: string): string | undefined {
  let start: number;
  if (text.startsWith('\n⚠ ')) start = 1;
  else if (text.startsWith('\r\n⚠ ')) start = 2;
  else return undefined;
  let end = text.length;
  if (text.endsWith('\r\n')) end -= 2;
  else if (text.endsWith('\n')) end -= 1;
  else return undefined;
  const body = text.slice(start, end);
  return body.endsWith('\n') || body.endsWith('\r') ? undefined : body;
}

function isProviderFailureBody(notice: string): boolean {
  return notice.startsWith('⚠ ')
    && (notice === NETWORK_ISSUE_NOTICE || GOOGLE_RPC_STATUS_ERROR.test(notice) || EXECUTOR_OR_REQUEST_ERROR.test(notice))
    && !BLANK_LINE.test(notice);
}

function isVerificationErrorText(text: string): boolean {
  return text.length <= MAX_PARSED_LENGTH && PERMISSION_DENIED_SIGNAL.test(text) && VERIFICATION_REASON.test(text);
}

/** Google's sentence first, then the whole line broken at its Status and Details (Orca antigravityExecutorErrorWords). */
function executorErrorWords(notice: string): string {
  if (notice.length > MAX_PARSED_LENGTH) return notice;
  const match = EXECUTOR_API_ERROR.exec(notice);
  if (!match) return isVerificationErrorText(notice) ? `${VERIFICATION_REQUIRED}\n${notice}` : notice;
  const [, lead, code, rawMessage, status, details] = match;
  const message = rawMessage!.trim();
  const summary = status === 'PERMISSION_DENIED' && details && VERIFICATION_REASON.test(details)
    ? VERIFICATION_REQUIRED
    : !message ? `Google returned error ${code} (${status}).`
      : details !== undefined && KEY_REASON.test(details) ? `Google rejected the API key: ${message}`
        : `Google returned an error: ${message}`;
  return [summary, lead, `Status: ${status}`, ...(details === undefined ? [] : [`Details: ${details}`])].join('\n');
}

/** A reply chunk that is wholly agy's failure notice ⇒ the failure's words; anything else ⇒ null. */
export function antigravityNoticeFailure(text: string): string | null {
  const body = unwrapWarningFrame(text);
  if (body !== undefined && isProviderFailureBody(body)) return executorErrorWords(body);
  const line = text.trim();
  if (text.length <= MAX_QUOTA_NOTICE_LENGTH && !line.includes('\n') && QUOTA_NOTICE_LEAD.test(line)) return line;
  if (text.length <= MAX_VERIFICATION_NOTICE_LENGTH && VERIFICATION_NOTICE.test(line)) return VERIFICATION_REQUIRED;
  return null;
}
