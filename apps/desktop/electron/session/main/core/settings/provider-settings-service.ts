import { providerConfigDefaults, providerCustomConfigEntrySchema, type ProviderCustomConfig } from '@shared/core/app-settings';
import { OverrideSettings } from './override-settings';

export const providerOverrideSettings = new OverrideSettings<ProviderCustomConfig>(
  'providerConfigs',
  () => providerConfigDefaults as Record<string, ProviderCustomConfig>,
  providerCustomConfigEntrySchema
);
