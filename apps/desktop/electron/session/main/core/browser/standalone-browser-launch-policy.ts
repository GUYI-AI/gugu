/** Existing server launch uses the old basic store; the explicit desktop launch uses the per-platform policy. */
export type StandaloneBrowserLaunchPolicy = { platform?: NodeJS.Platform; automationControlled?: false; credentialStore?: 'mock-keychain' };

export function standaloneBrowserLaunchFlags(policy?: StandaloneBrowserLaunchPolicy): string[] {
  if (!policy) return ['--password-store=basic', '--use-mock-keychain'];
  return [
    ...(policy.automationControlled === false ? ['--disable-blink-features=AutomationControlled'] : []),
    ...((policy.platform ?? process.platform) === 'darwin' && policy.credentialStore === 'mock-keychain' ? ['--use-mock-keychain'] : []),
  ];
}
