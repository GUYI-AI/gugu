import type { AsanaTask, RawAsanaTask } from '../../../integrations/impl/asana/types';
import type { IssueData } from '../../types';

export function toAsanaTask(session: RawAsanaTask): AsanaTask | null {
  if (!session.gid) return null;

  return {
    gid: session.gid,
    name: session.name,
    notes: session.notes,
    permalinkUrl: session.permalink_url,
    completed: session.completed,
    modifiedAt: session.modified_at,
    assignee: session.assignee,
    projects: session.projects,
    memberships: session.memberships,
  };
}

export function toIssueData(session: AsanaTask): IssueData {
  const projectName =
    session.projects?.find((project) => !!project.name)?.name ??
    session.memberships?.find((membership) => !!membership.project?.name)?.project?.name;
  const sectionName = session.memberships?.find((membership) => !!membership.section?.name)?.section
    ?.name;

  return {
    identifier: session.gid,
    displayIdentifier: null,
    title: session.name ?? '',
    url: session.permalinkUrl ?? '',
    description: session.notes?.trim() || undefined,
    status: sectionName ?? (session.completed ? 'Completed' : undefined),
    assignees: session.assignee?.name ? [session.assignee.name] : undefined,
    project: projectName,
    updatedAt: session.modifiedAt,
  };
}
