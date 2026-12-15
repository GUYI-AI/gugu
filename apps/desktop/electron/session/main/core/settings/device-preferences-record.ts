import { appSettings } from '@main/db/schema';
import { adoptRows, MachineRecord } from '@main/db/machine-record';

/** The stored delta of `devicePreferences` over its defaults (settings-service.ts), and when the old localStorage keys moved. */
type DevicePreferencesRecord = { devicePreferences: unknown; localStorageMoved: string };

export const LOCAL_STORAGE_MOVED_KEY = 'migration.device-preferences-localstorage-v1';

export const devicePreferencesRecord = new MachineRecord<DevicePreferencesRecord>('device-preferences.json', () =>
  adoptRows<DevicePreferencesRecord>(appSettings, 'app_settings', {
    devicePreferences: 'devicePreferences',
    [LOCAL_STORAGE_MOVED_KEY]: 'localStorageMoved',
  }));
