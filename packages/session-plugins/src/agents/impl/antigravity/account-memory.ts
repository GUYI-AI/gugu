import { readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AgentAuthContext } from '@gugu/session-core/agents/plugins';
import { accountFingerprint } from './acp-tier';

/**
 * Which Google account a keychain sign-in is, without reading the keychain's secret.
 *
 * agy's status line names the account it signed in with (./status-line-quota.ts). After such a reading Gugu keeps
 * `{fingerprint, email}` beside the account root; `fingerprint` is the account generation `accountFingerprint` already
 * uses for the tier cache (token file metadata and the keychain item's metadata, never a password). While it is
 * unchanged, the sign-in is still that account; once it changes (another sign-in, a sign-out, an agy update), the email
 * is not offered until agy names the account again. Where there is no reliable generation (Secret Service), nothing is kept.
 */
const MEMORY_FILE = '.gugu-cli-account.json';
type Context = Pick<AgentAuthContext, 'cli' | 'env' | 'exec'>;

export async function rememberAgyAccount(ctx: Context, before: string | null, email: string): Promise<void> {
  const root = ctx.env.GEMINI_HOME?.trim();
  if (!root || !before || before !== await accountFingerprint(ctx)) return;
  const target = join(root, MEMORY_FILE);
  const staging = `${target}.${randomUUID()}.tmp`;
  await writeFile(staging, JSON.stringify({ fingerprint: before, email }), { mode: 0o600 });
  await rename(staging, target);
}

export async function rememberedAgyAccount(ctx: Context): Promise<string | undefined> {
  const root = ctx.env.GEMINI_HOME?.trim();
  if (!root) return undefined;
  const kept = await readFile(join(root, MEMORY_FILE), 'utf8').then(text => JSON.parse(text) as { fingerprint?: unknown; email?: unknown }, () => null);
  if (typeof kept?.email !== 'string' || typeof kept.fingerprint !== 'string') return undefined;
  return kept.fingerprint === await accountFingerprint(ctx) ? kept.email : undefined;
}
