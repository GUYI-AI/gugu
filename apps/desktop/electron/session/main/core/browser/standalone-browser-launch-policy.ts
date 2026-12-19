/** Existing server launch uses the old basic store; the explicit desktop launch uses the per-platform policy. */
export type StandaloneBrowserLaunchPolicy = { platform?: NodeJS.Platform; automationControlled?: false; credentialStore?: 'mock-keychain';
  /**
   * The display's scale. Chrome's screencast copies a page at the scale Chrome was started with, not at the emulated one
   * (measured on Chrome 155: a 400×800 page emulated at 2x gave 400×800 frames, 800×1600 when started at 2x), so a page on
   * a Retina display is only sharp when Chrome starts at its scale.
   */
  deviceScaleFactor?: number };

export function standaloneBrowserLaunchFlags(policy?: StandaloneBrowserLaunchPolicy): string[] {
  if (!policy) return ['--password-store=basic', '--use-mock-keychain'];
  return [
    ...(policy.automationControlled === false ? ['--disable-blink-features=AutomationControlled'] : []),
    ...((policy.platform ?? process.platform) === 'darwin' && policy.credentialStore === 'mock-keychain' ? ['--use-mock-keychain'] : []),
    ...(policy.deviceScaleFactor !== undefined ? [`--force-device-scale-factor=${deviceScale(policy.deviceScaleFactor)}`] : []),
  ];
}

function deviceScale(factor: number): number {
  if (!Number.isFinite(factor) || factor < 1 || factor > 4) throw new Error(`Invalid display scale ${factor}`);
  return factor;
}
