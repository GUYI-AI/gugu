import * as sessionServices from '../session-extension-services';
import { windowWorkspaceRequest } from './app-workspace-account';

/** A late program callback cannot open a new resource for an already-ended task. */
export async function projectionSessionProject(sessionId: string): Promise<string> {
  const session = await (windowWorkspaceRequest() ?? sessionServices).sessionProject(sessionId);
  if (!session || session.archivedAt !== null) throw new Error('Projection task has ended');
  return session.projectId;
}
