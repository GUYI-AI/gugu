/**
 * The categories the import page shows and automatic sync can follow: sessions (`tasks`), a CLI's own terminal
 * configuration (settings, rules, MCP, skills and the like, imported into Gugu's copy of that CLI), and the skills and
 * connectors outside apps bring. The renderer receives metadata, never native configuration or source paths.
 */
export const ENVIRONMENT_IMPORT_CATEGORIES = ['tasks', 'configuration', 'skills', 'connectors'] as const;
export type EnvironmentImportCategory = typeof ENVIRONMENT_IMPORT_CATEGORIES[number];
/** Outside apps: the exports Grok Bots write into Downloads, and WorkBuddy's folder. */
export const ENVIRONMENT_IMPORT_SOURCES = ['grok-bot', 'workbuddy'] as const;
export type EnvironmentImportSource = typeof ENVIRONMENT_IMPORT_SOURCES[number];
/** What outside apps bring: skills (into the skill library) and connectors (a reconnect guide). */
export const OUTSIDE_IMPORT_CATEGORIES = ['skills', 'connectors'] as const;
export type OutsideImportCategory = typeof OUTSIDE_IMPORT_CATEGORIES[number];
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
  category: OutsideImportCategory;
  selection: EnvironmentImportSelection[];
};

export function isOutsideImportCategory(value: unknown): value is OutsideImportCategory {
  return typeof value === 'string' && (OUTSIDE_IMPORT_CATEGORIES as readonly string[]).includes(value);
}

export function isEnvironmentImportSource(value: unknown): value is EnvironmentImportSource {
  return typeof value === 'string' && (ENVIRONMENT_IMPORT_SOURCES as readonly string[]).includes(value);
}
