/** The renderer receives metadata, never native configuration or source paths. */
export const ENVIRONMENT_IMPORT_CATEGORIES = ['tasks', 'projects', 'memories', 'skills', 'connectors'] as const;
export type EnvironmentImportCategory = typeof ENVIRONMENT_IMPORT_CATEGORIES[number];
/** Where a category is read from: the ChatGPT (Codex) home on this computer, the exports Grok Bots wrote into Downloads,
 * or WorkBuddy's folder on this computer. */
export const ENVIRONMENT_IMPORT_SOURCES = ['codex', 'grok-bot', 'workbuddy'] as const;
export type EnvironmentImportSource = typeof ENVIRONMENT_IMPORT_SOURCES[number];
export type EnvironmentImportSelection = { localSourceId: string; fingerprint: string };
export type EnvironmentImportItem = {
  localSourceId: string;
  fingerprint: string | null;
  name: string;
  status: 'ready' | 'existing' | 'imported' | 'conflict' | 'skipped' | 'failed';
  reason?: string;
};
/** `absent`: the app is not on this computer, so the source has nothing to show. */
export type EnvironmentImportScan = { count: number; items: EnvironmentImportItem[]; absent?: true };
export type EnvironmentImportRequest = {
  requestId: string;
  source: EnvironmentImportSource;
  category: Exclude<EnvironmentImportCategory, 'tasks'>;
  selection: EnvironmentImportSelection[];
};

export function isEnvironmentImportCategory(value: unknown): value is EnvironmentImportCategory {
  return typeof value === 'string' && (ENVIRONMENT_IMPORT_CATEGORIES as readonly string[]).includes(value);
}

export function isEnvironmentImportSource(value: unknown): value is EnvironmentImportSource {
  return typeof value === 'string' && (ENVIRONMENT_IMPORT_SOURCES as readonly string[]).includes(value);
}
