import { sessionDataAccountId } from '@main/db/session-data-dir';
import { fileRefOf, isWorkspace } from '@shared/extensions/app-runtime-protocol';
import type { AppAccountRequest } from '../apps/app-workspace-account';

/** The account owns the row and editor buffers. Never accept a path to the working directory from the page. */
export async function accountAppWorkspace(input: AppAccountRequest) {
  if (!input?.accountId || input.accountId !== sessionDataAccountId()) throw new Error('Wrong account for this workspace');
  if (input.kind === 'page') {
    const { servePageCall } = await import('../apps/app-page-link');
    return servePageCall(input.call);
  }
  if (input.kind === 'folder') {
    const { resolveFolderWorkspace } = await import('./folder-workspace');
    return resolveFolderWorkspace(input.path);
  }
  if (input.kind === 'roster') {
    const { appAgentRoster } = await import('../session-extension-services');
    return [...await appAgentRoster(process.env)];
  }
  if (input.kind === 'notifications') {
    const { notificationPreferences } = await import('../session-extension-services');
    return (await notificationPreferences()).notificationSettings();
  }
  if (input.kind === 'session' && typeof input.sessionId === 'string' && input.sessionId) {
    const { agentSessionContext } = await import('../apps/app-agent-context');
    return agentSessionContext(input.sessionId, input.includeAgent === true);
  }
  if (input.kind === 'sessionProject' && typeof input.sessionId === 'string' && input.sessionId) {
    const { sessionProject } = await import('../session-extension-services');
    return await sessionProject(input.sessionId) ?? null;
  }
  if (input.kind !== 'draft') throw new Error('Invalid App workspace request');
  const ref = fileRefOf({ workspace: input.workspace, id: input.id });
  if (!isWorkspace(ref) || !('id' in ref) || typeof ref.id !== 'string') throw new Error('Expected a workspace file');
  const { draftHere } = await import('../apps/app-files');
  return draftHere(ref, input.text);
}
