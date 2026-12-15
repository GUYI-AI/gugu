import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi';
import type { ErrorDetail } from './bridge-protocol';
import { transferBudgetFull } from '@gugu/core/cloud/transferBudget';

/** Bytes that do not match their pinned sha256 reach no App: the read fails with the code, nothing of it delivered. */
export const integrityRefusal = (error: unknown) => new AppFileError('failed', error instanceof Error ? `${error.message}: nothing of this file was read` : 'integrity_failed');

/** A refusal of `gugu.files`: `code` and `detail` are what an App branches on (bridge-protocol.ts `ErrorDetail`), the message is for people. */
export class AppFileError extends Error {
  constructor(
    readonly code: 'denied' | 'invalid' | 'failed' | 'not-found' | 'ambiguous' | 'too-large' | 'content-changed' | 'name-taken' | 'unavailable' | 'read-only',
    message: string,
    readonly detail?: ErrorDetail,
  ) {
    super(message);
  }
}
const UNANSWERED = 'unanswered';
/** The server never answered (offline, the request failed): unlike a refusal, this says nothing about the file or the chat. */
export const unanswered = (error: unknown) => error instanceof AppFileError && error.detail?.reason === UNANSWERED;
/**
 * A database call's error as an App sees it. Status 0 is no HTTP answer at all (offline, the request failed: `unanswered`);
 * anything with a status, a gateway's 5xx included, is the server's answer.
 */
export const dbFailure = ({ error, status }: { error: { message: string }; status: number }, code: AppFileError['code'] = 'failed') =>
  new AppFileError(code, error.message, status === 0 ? { reason: UNANSWERED } : undefined);

/** The folder's codes (子文件夹, gugu-supabase 20261016012659): its refusals carry one in `hint`, its message is for people. */
const FOLDER_CODES: Readonly<Record<string, AppFileError['code']>> = {
  workspace_name_taken: 'name-taken',
  workspace_system_folder: 'denied',
  workspace_folder_not_yours: 'denied',
  workspace_item_not_yours: 'denied',
  workspace_folder_not_found: 'not-found',
  workspace_not_a_folder: 'invalid',
  workspace_bad_parent: 'invalid',
  workspace_too_deep: 'invalid',
  workspace_bad_kind: 'invalid',
  workspace_folder_not_empty: 'invalid',
  workspace_mkdir: 'invalid',
  workspace_move: 'invalid',
  workspace_document_type: 'invalid',
  workspace_not_member: 'denied',
  workspace_item_not_found: 'not-found',
  workspace_version_conflict: 'content-changed',
  // Folder rules (gugu-supabase 20261205010000): a write a rule refuses, and the refusals of saving rules.
  workspace_rule_denied: 'denied',
  workspace_rule_folder_too_large: 'invalid',
  workspace_rules_syntax: 'invalid',
  workspace_rules_not_yours: 'denied',
  workspace_rules_conflict: 'content-changed',
  // How long a cloud copy is kept (gugu-supabase #68 `file_storage_mark_as`): someone else's upload; no cloud copy.
  file_transfer_denied: 'denied',
  file_transfer_invalid: 'invalid',
  // A file kept on a device with no readable cloud copy, to be copied: its device uploads it first (gugu-dev#2137).
  file_upload_needed: 'unavailable',
};

/**
 * What a door's refusal was, in the codes an App branches on: every door says its code in `hint` (its message is a
 * sentence for people, which already-shipped clients read as it is).
 */
export function codeOf(error: { message: string; hint?: string | null }): AppFileError['code'] {
  return (error.hint ? FOLDER_CODES[error.hint] : undefined) ?? 'failed';
}

/**
 * What a folder-rules refusal says besides its code, for an App to show or act on: which statement refused a write
 * (`folder-rule`: its line, the block's `match`, the operation, the path, the statement and its message), or where saved
 * rules do not parse (`rules-syntax`: line, column, message). The database says it as JSON in `details`.
 */
export function folderRuleDetail(code: string | null | undefined, details: string | null | undefined): ErrorDetail | undefined {
  const reason = code === 'workspace_rule_denied' ? 'folder-rule' : code === 'workspace_rules_syntax' ? 'rules-syntax' : null;
  if (!reason) return undefined;
  let said: unknown = null;
  try { said = JSON.parse(details ?? ''); } catch { /* an older backend said no details: the reason alone */ }
  const kept = Object.entries(said && typeof said === 'object' ? said : {})
    .filter((entry): entry is [string, string | number] => typeof entry[1] === 'string' || typeof entry[1] === 'number');
  return { ...Object.fromEntries(kept), reason };
}

/**
 * What attachments/* said a refusal was, in the codes an App branches on. A folder's own refusal comes through as the
 * database's hint (gugu-supabase: the function passes `workspace_*` on), read as every door's is (`FOLDER_CODES`); the
 * function's own codes after that. An upload it no longer has is this side's failure, not a file that is not there.
 */
const ATTACHMENTS_CODES: Readonly<Record<string, AppFileError['code']>> = {
  denied: 'denied',
  invalid: 'invalid',
  too_large: 'too-large',
  read_only: 'read-only',
};

/** The code a refusal keeps on its way out: the door's own, or what attachments/* said; anything else failed. */
export function refusalCode(error: unknown): AppFileError['code'] {
  if (error instanceof AppFileError) return error.code;
  if (transferBudgetFull(error)) return 'unavailable';
  if (error instanceof AttachmentsError) return FOLDER_CODES[error.code] ?? ATTACHMENTS_CODES[error.code] ?? 'failed';
  return 'failed';
}

/** What a refusal carries besides its code: its own detail, or a folder rule's as attachments/* passed it on. */
export function refusalDetail(error: unknown): ErrorDetail | undefined {
  if (error instanceof AppFileError) return error.detail;
  // A used-up transfer allowance (`@@@transfer-full`): which one, as `bridgeFailure` says it.
  const full = transferBudgetFull(error);
  if (full) return { reason: 'transfer-full', ...full };
  return error instanceof AttachmentsError ? folderRuleDetail(error.code, error.details) : undefined;
}
