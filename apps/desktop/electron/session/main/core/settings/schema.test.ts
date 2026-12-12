import { describe, expect, it } from 'vitest';
import { APP_SETTINGS_SCHEMA_MAP, appSettingsSchema } from './schema';

// `AppSettingsKeys` (settings-service) is `Object.keys(appSettingsSchema.shape)`, and every read and write
// validates through `APP_SETTINGS_SCHEMA_MAP[key]`. The two must name the same keys, in the same order,
// with the same schema for each key.
describe('appSettingsSchema and APP_SETTINGS_SCHEMA_MAP', () => {
  it('list the same keys in the same order', () => {
    expect(Object.keys(appSettingsSchema.shape)).toEqual(Object.keys(APP_SETTINGS_SCHEMA_MAP));
    expect(Object.keys(appSettingsSchema.shape)).toEqual([
      'autoReviewModel',
      'contextThresholds',
      'localProject',
      'project',
      'sessions',
      'defaultAgent',
      'newSessionMemory',
      'agentInstalls',
      'dataImport',
      'keyboard',
      'notifications',
      'devicePreferences',
      'openIn',
      'interface',
      'terminal',
      'browserPreview',
      'browser',
      'resourceMonitor',
      'changesViewMode',
    ]);
  });

  it('validate each key with the very same schema', () => {
    for (const key of Object.keys(APP_SETTINGS_SCHEMA_MAP) as Array<keyof typeof APP_SETTINGS_SCHEMA_MAP>) {
      expect(appSettingsSchema.shape[key]).toBe(APP_SETTINGS_SCHEMA_MAP[key]);
    }
  });
});
