import type { LocalProject } from '@shared/projects';
import type { MountedProject, ProjectStore, UnmountedProjectPhase, UnregisteredProject } from './project';

// State guards over a ProjectStore. They only read `state`, so they live in a leaf module: readers that narrow a store
// (project-selectors, session-selectors) need not load project.ts and the session stores it constructs.

type UnmountedProject = ProjectStore & {
  state: 'unmounted';
  data: LocalProject;
  phase: UnmountedProjectPhase;
  error: string | undefined;
  errorCode: 'path-not-found' | 'path-access-blocked' | undefined;
};

export function isUnregisteredProject(p: ProjectStore): p is UnregisteredProject {
  return p.state === 'unregistered';
}

export function isUnmountedProject(p: ProjectStore): p is UnmountedProject {
  return p.state === 'unmounted';
}

export function isMountedProject(p: ProjectStore): p is ProjectStore & {
  state: 'mounted';
  mountedProject: MountedProject;
  data: LocalProject;
} {
  return p.state === 'mounted';
}
