import { join } from 'node:path';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { PROJECT_CONFIG_FILE_NAMES } from '@shared/core/project-settings/project-settings';

/**
 * What a sandboxed agent may not write in its project: settings that a session without a sandbox, or Gugu, runs programs from by
 * itself. Not `.git`: git remote add, git push -u and npm install with husky write there, and the git that reads for Gugu runs in a box too (`sandboxed-git.ts`).
 */
export const projectGuard = (project: string): string[] => [
  ...PROJECT_CONFIG_FILE_NAMES,
  ...pluginRegistry.getAll().flatMap(({ capabilities }) => capabilities.sessionBundle.projectSettings),
].map((name) => join(project, name));
