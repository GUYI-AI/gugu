import {
  SHAREABLE_PROJECT_SETTINGS_WRITE_FIELDS,
  type ShareableProjectSettings,
  type ShareableProjectSettingsWriteField,
} from '@shared/core/project-settings/project-settings';

type ShareableFieldAccessor = {
  get(settings: ShareableProjectSettings): unknown;
  set(settings: ShareableProjectSettings, value: unknown): void;
};

function ensureScripts(
  settings: ShareableProjectSettings
): NonNullable<ShareableProjectSettings['scripts']> {
  settings.scripts ??= {};
  return settings.scripts;
}

export const SHAREABLE_FIELD_ACCESSORS = {
  preservePatterns: {
    get: (settings) => settings.preservePatterns,
    set: (settings, value) => {
      settings.preservePatterns = value as string[] | undefined;
    },
  },
  shellSetup: {
    get: (settings) => settings.shellSetup,
    set: (settings, value) => {
      settings.shellSetup = value as string | undefined;
    },
  },
  'scripts.setup': {
    get: (settings) => settings.scripts?.setup,
    set: (settings, value) => {
      ensureScripts(settings).setup = value as string | undefined;
    },
  },
  'scripts.run': {
    get: (settings) => settings.scripts?.run,
    set: (settings, value) => {
      ensureScripts(settings).run = value as string | undefined;
    },
  },
  'scripts.teardown': {
    get: (settings) => settings.scripts?.teardown,
    set: (settings, value) => {
      ensureScripts(settings).teardown = value as string | undefined;
    },
  },
} satisfies Record<ShareableProjectSettingsWriteField, ShareableFieldAccessor>;

export function mergeShareableProjectSettings(
  ...sources: ShareableProjectSettings[]
): ShareableProjectSettings {
  const next: ShareableProjectSettings = {};

  for (const source of sources) {
    for (const field of SHAREABLE_PROJECT_SETTINGS_WRITE_FIELDS) {
      const value = SHAREABLE_FIELD_ACCESSORS[field].get(source);
      if (value !== undefined) {
        SHAREABLE_FIELD_ACCESSORS[field].set(next, value);
      }
    }
  }

  return next;
}
