import { describe, expect, it } from 'vitest';
import { standaloneBrowserLaunchFlags } from './standalone-browser-launch-policy';

describe('browser launch compatibility', () => {
  it('keeps the existing server arguments without a launch policy', () => {
    expect(standaloneBrowserLaunchFlags()).toEqual(['--password-store=basic', '--use-mock-keychain']);
  });
  it('allows only macOS to select the mock keychain for a standalone profile', () => {
    expect(standaloneBrowserLaunchFlags({ platform: 'darwin', credentialStore: 'mock-keychain' })).toEqual(['--use-mock-keychain']);
    for (const platform of ['win32', 'linux'] as const) {
      expect(standaloneBrowserLaunchFlags({ platform, credentialStore: 'mock-keychain' })).toEqual([]);
    }
  });
  it('starts Chrome at the display scale the desktop gives, and refuses a scale no display has', () => {
    expect(standaloneBrowserLaunchFlags({ deviceScaleFactor: 2 })).toEqual(['--force-device-scale-factor=2']);
    expect(standaloneBrowserLaunchFlags({ deviceScaleFactor: 1.5 })).toEqual(['--force-device-scale-factor=1.5']);
    for (const factor of [0, Number.NaN, 8]) expect(() => standaloneBrowserLaunchFlags({ deviceScaleFactor: factor })).toThrow('Invalid display scale');
  });
  it('sets the requested automation flag only on opt-in', () => {
    expect(standaloneBrowserLaunchFlags({ automationControlled: false })).toEqual(['--disable-blink-features=AutomationControlled']);
    expect(standaloneBrowserLaunchFlags({})).toEqual([]);
  });
});
