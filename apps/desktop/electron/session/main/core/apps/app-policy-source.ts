import type { AppPolicy, AppWithheld } from '@gugu/edition-api/contract/shared';

/**
 * @@@app-policy-source - The edition is bundled with the process's entry, not with the session host, so the host is
 * handed its App policy (setAppPolicy) instead of importing it: an import here would be a second copy that knows nothing.
 */
let policy: AppPolicy | null = null;

export function appWithheld(appId: string): AppWithheld | null {
  return policy?.withheld(appId) ?? null;
}

export async function refreshAppPolicy(): Promise<void> {
  await policy?.refresh();
}

export function holdAppPolicy(next: AppPolicy): void {
  policy = next;
}
