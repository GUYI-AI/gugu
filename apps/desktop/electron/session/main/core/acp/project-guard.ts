import { join } from 'node:path';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { PROJECT_CONFIG_FILE_NAMES } from '@shared/core/project-settings/project-settings';

/** What a sandboxed agent may not write in its project: settings that a session without a sandbox, or Gugu, would run programs from. */
export const projectGuard = (project: string): string[] => [
  '.git/config', '.git/hooks', ...PROJECT_CONFIG_FILE_NAMES,
  ...pluginRegistry.getAll().flatMap(({ capabilities }) => capabilities.sessionBundle.projectSettings),
].map((name) => join(project, name));
