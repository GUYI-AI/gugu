import { desktopIpc } from '@/platform/desktopIpc';
import { rendererLogger } from '@/lib/log';
import { WINDOW_SETTINGS_CHANNEL } from '../../../../../shared/device-preferences';
import { appSettingsModel, getAppSettingValueSnapshot, LOCAL_SETTINGS_HOST_KEY } from './app-settings-client';

const log = rendererLogger('settings');

/**
 * Tells the desktop window the account's settings that take effect in it (@@@window-settings, window-settings.ts): what is
 * known now, then each value read or changed — another account's when the window switches to it.
 */
export function tellWindowSettings(): void {
  const ipc = desktopIpc();
  if (!ipc) return;
  for (const key of ['keyboard', 'browser'] as const) {
    let told: string | undefined;
    const tell = () => {
      const value = getAppSettingValueSnapshot(key);
      const now = JSON.stringify(value);
      if (value === undefined || now === told) return;
      told = now;
      ipc.invoke(WINDOW_SETTINGS_CHANNEL, { [key]: value }).catch((error: unknown) => {
        told = undefined;
        log.error({ key, error: String(error) }, 'a setting did not take effect in the window');
      });
    };
    appSettingsModel.subscribe([key, LOCAL_SETTINGS_HOST_KEY], tell);
    tell();
  }
}
