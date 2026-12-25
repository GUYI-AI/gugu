import type { AppRefusals, AppWithheld } from '@gugu/edition-api/contract/shared';

/**
 * Whether the account may not use an App, and in what words; null: it may. The one place this is decided: the host, the
 * phone's App store and the screens all ask it and only say what it answers.
 */
export function withheldBy(refusals: AppRefusals | undefined, appId: string, preinstalled: boolean): AppWithheld | null {
  if (!refusals || preinstalled) return null;
  return Object.hasOwn(refusals.apps, appId) ? refusals.apps[appId]! : refusals.all;
}
