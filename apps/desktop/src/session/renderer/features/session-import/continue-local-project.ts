import type { ResumeProject } from '@shared/core/session-history/session-history';
import type { ImportLocalSessionParams, ImportLocalSessionResult } from '@shared/core/session-import/session-import';

export type ContinueLocalProjectDeps = {
  createGroup(name: string): Promise<string>;
  mountFolder(place: { chatId: string; deviceId: string; path: string }): Promise<void>;
  importSession(params: ImportLocalSessionParams): Promise<ImportLocalSessionResult>;
  /** The imported agent's seat in the group, taken now rather than when its session first starts. */
  ensureSeat(session: { projectId: string; sessionId: string }): Promise<void>;
  archiveGroup(chatId: string): Promise<void>;
};

/**
 * Go on with a project from another tool: one group named after its folder, the folder mounted on it, and the one session
 * the person pressed. Its other sessions stay where they are. What cannot be finished leaves no empty group behind.
 */
export async function continueLocalProject(
  { directory, name, session }: ResumeProject,
  deviceId: string,
  deps: ContinueLocalProjectDeps,
): Promise<{ chatId: string; projectId: string; sessionId: string }> {
  const chatId = await deps.createGroup(name);
  try {
    const folder = { deviceId, path: directory };
    await deps.mountFolder({ chatId, ...folder });
    const { projectId, sessionId } = await importIntoGroup(session, { chatId, folder }, deps);
    return { chatId, projectId, sessionId };
  } catch (error) {
    // The first failure is the one to say; one in the clean-up is added to it.
    await deps.archiveGroup(chatId).catch((cleanup: unknown) => { throw new AggregateError([error, cleanup], String(error)); });
    throw error;
  }
}

/** One more session of that folder, brought into its group: 「还有 N 条旧对话」 imports the one pressed. */
export async function importIntoGroup(
  { engine, providerSessionId, filePath, title, cwd }: ResumeProject['session'],
  { chatId, folder }: { chatId: string; folder: { deviceId: string; path: string } },
  deps: Pick<ContinueLocalProjectDeps, 'importSession' | 'ensureSeat'>,
): Promise<ImportLocalSessionResult> {
  const imported = await deps.importSession({
    engine, providerSessionId, filePath, title, cwd, sessionView: 'general', birthGroup: { chatId, asTask: false, folder },
  });
  await deps.ensureSeat({ projectId: imported.projectId, sessionId: imported.sessionId });
  return imported;
}
