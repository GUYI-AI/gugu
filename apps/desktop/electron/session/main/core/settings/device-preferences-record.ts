import { appSettings } from '@main/db/schema';
import { adoptRows, MachineRecord } from '@main/db/machine-record';

/** The stored delta of `devicePreferences` over its defaults (settings-service.ts), and when the old localStorage keys moved. */
type DevicePreferencesRecord = { devicePreferences: unknown; localStorageMoved: string };

const LOCAL_STORAGE_MOVED_KEY = 'migration.device-preferences-localstorage-v1';

const record = new MachineRecord<DevicePreferencesRecord>('device-preferences.json', () =>
  adoptRows<DevicePreferencesRecord>(appSettings, 'app_settings', {
    devicePreferences: 'devicePreferences',
    [LOCAL_STORAGE_MOVED_KEY]: 'localStorageMoved',
  }));

// @@@device-preferences-owner - The file belongs to the desktop window. A Gugu server (the same main without a window,
// and the process each account will run in) never opens it: it has no screen, so it reads the factory values and
// refuses a write. Two processes of one computer therefore never adopt or write it at once.
const onServer = () => process.env.GUGU_SERVER_MODE === '1';
function refuseOnServer(): void {
  if (onServer()) throw new Error('A Gugu server has no device preferences: they belong to the desktop window');
}

export function readDevicePreferencesDelta(): unknown {
  return onServer() ? null : record.get('devicePreferences');
}

export function writeDevicePreferencesDelta(delta: unknown): void {
  refuseOnServer();
  record.set('devicePreferences', delta === null ? undefined : delta);
}

export function localStorageKeysMoved(): boolean {
  refuseOnServer();
  return record.get('localStorageMoved') !== null;
}

export function noteLocalStorageKeysMoved(): void {
  refuseOnServer();
  record.set('localStorageMoved', new Date().toISOString());
}
