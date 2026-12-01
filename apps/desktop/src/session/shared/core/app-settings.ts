import type z from 'zod';
import type {
  appSettingsSchema,
  changesViewModeSchema,
  newSessionMemorySchema,
  projectSettingsSchema,
  providerCustomConfigEntrySchema,
  sessionSettingsSchema,
} from '@main/core/settings/schema';
export type ProjectSettings = z.infer<typeof projectSettingsSchema>;
export type SessionSettings = z.infer<typeof sessionSettingsSchema>;
export type ProviderCustomConfig = z.infer<typeof providerCustomConfigEntrySchema>;
export type ChangesViewMode = z.infer<typeof changesViewModeSchema>;
export type NewSessionMemory = z.infer<typeof newSessionMemorySchema>;
export type ChangesSection = keyof ChangesViewMode;
export type ChangesListViewMode = ChangesViewMode[ChangesSection];
export type AppSettings = z.infer<typeof appSettingsSchema>;
export type AppSettingsKey = keyof AppSettings;
