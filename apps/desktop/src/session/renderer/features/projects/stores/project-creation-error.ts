import type { ProjectPathConflict } from '@shared/projects';

/** Keep path-conflict diagnostics typed until a UI boundary instead of parsing SQLite text. */
export class ProjectPathConflictError extends Error {
  readonly conflict: ProjectPathConflict;

  constructor(conflict: ProjectPathConflict) {
    super(
      `That folder is already registered as a ${conflict.workspaceProvider} workspace "${conflict.name}" (${conflict.id}). ` +
        'Choose another folder.'
    );
    this.name = 'ProjectPathConflictError';
    this.conflict = conflict;
  }
}
