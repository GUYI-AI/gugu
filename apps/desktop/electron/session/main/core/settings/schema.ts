import { createAppSettingsSchemas } from '@shared/core/app-settings';
import { isValidProviderId } from '../agents/plugin-registry';

export const { APP_SETTINGS_SCHEMA_MAP, appSettingsSchema } = createAppSettingsSchemas(isValidProviderId);
