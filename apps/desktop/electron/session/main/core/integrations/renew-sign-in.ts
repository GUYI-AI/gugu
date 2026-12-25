import type { McpOAuthCredentials } from '@gugu/session-plugins/integrations';
import { encryptedAppSecretsStore } from '@main/core/secrets/encrypted-app-secrets-store';
import { log } from '@main/lib/logger';
import { hostCopy } from '../../../../foundation/host-locale-store';
import { SecureStorageUnavailableError } from '../../../../foundation/secrets/secure-storage-unavailable';
import { refreshMcpCredentials } from './mcp-oauth-flow';

/** A sign-in as stored; `replace` is false when that changed since (disconnected, signed in again): theirs stays. */
type StoredSignIn = { credentials: McpOAuthCredentials; replace(next: McpOAuthCredentials): Promise<boolean> };
type Renewed = { over: string; next: McpOAuthCredentials; saving?: Promise<boolean> };

const renewing = new Map<string, Promise<McpOAuthCredentials | null>>();
const unsaved = new Map<string, Renewed>();

/** What to use for a stored sign-in: itself, or the one that renewed it and is still to be saved. */
export function signInInUse(key: string, stored: McpOAuthCredentials): McpOAuthCredentials {
  const renewed = unsaved.get(key);
  return renewed?.over === JSON.stringify(stored) ? renewed.next : stored;
}

/**
 * @@@renew-then-save - A provider may end the old refresh token as it gives the new one, so the new one is the only one.
 * Nothing is renewed until the secret store has shown it can save; one that then does not save is used from memory and
 * saved again until it is, or until the person's own change wins. Callers share a renewal. Null when `read` finds none.
 */
export function renewSignIn(key: string, read: () => Promise<StoredSignIn | null>): Promise<McpOAuthCredentials | null> {
  const pending = renewing.get(key) ?? renew(key, read).finally(() => renewing.delete(key));
  renewing.set(key, pending);
  return pending;
}

async function renew(key: string, read: () => Promise<StoredSignIn | null>): Promise<McpOAuthCredentials | null> {
  await encryptedAppSecretsStore.readyToSave().catch((error: unknown) => {
    throw error instanceof SecureStorageUnavailableError ? new SecureStorageUnavailableError(hostCopy().hostErrors.signInNotKept) : error;
  });
  // A save of the one before that is under way ends first: from here to the end of this renewal nothing else writes.
  await unsaved.get(key)?.saving?.catch(() => false);
  const stored = await read();
  if (!stored) return null;
  const next = await refreshMcpCredentials(signInInUse(key, stored.credentials));
  const renewed: Renewed = { over: JSON.stringify(stored.credentials), next };
  unsaved.set(key, renewed);
  const save = () => renewed.saving = stored.replace(next).then((saved) => {
    if (unsaved.get(key) === renewed) unsaved.delete(key);
    return saved;
  });
  let saved: boolean;
  try { saved = await save(); } catch (error) {
    log.warn('A renewed sign-in is not saved yet: used from memory, and saved again until it is', { error: error instanceof Error ? error.name : 'unknown' });
    void saveAgain(key, () => unsaved.get(key) === renewed, save);
    return next;
  }
  return saved ? next : (await read())?.credentials ?? null;
}

async function saveAgain(key: string, wanted: () => boolean, save: () => Promise<boolean>): Promise<void> {
  for (let wait = 1_000; wanted(); wait = Math.min(wait * 2, 60_000)) {
    await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref(); });
    if (wanted() && !renewing.has(key)) await save().catch(() => false);
  }
}
