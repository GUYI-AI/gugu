import { sessionIdOf } from '@shared/extensions/app-runtime-protocol';

/** Open a local database session or a remote session listed by the window, including its last offline view. */
interface ShowSessionDeps {
  /** This computer's session as its task list has it: its project, or null — none here, or archived (`sessionHere`). */
  projectHere(sessionId: string): Promise<string | null>;
  /** The project the window's task list has another computer's session under, or null (renderer command; may fail). */
  projectListed(sessionId: string): Promise<string | null>;
  /** Bring the session up (the way an agent's banner brings its session up). */
  bringUp(session: { sessionId: string; projectId: string }): Promise<void>;
}

const coded = (code: 'not-found' | 'failed', message: string) => Object.assign(new Error(message), { code });

export async function showSession(id: unknown, deps: ShowSessionDeps): Promise<void> {
  const sessionId = sessionIdOf(id);
  const projectId =
    (await deps.projectHere(sessionId)) ??
    // A window that cannot answer (not up yet, reloading, gone, past the command's wait) is `failed`, its reason said;
    // an answer that comes after that is nobody's, so nothing comes up late.
    (await deps.projectListed(sessionId).catch((error: unknown) => {
      throw coded('failed', `The task page did not answer (${error instanceof Error ? error.message : String(error)}): try again once it shows`);
    }));
  if (!projectId) throw coded('not-found', `Session ${sessionId} is not on this computer or in your task list`);
  await deps.bringUp({ sessionId, projectId });
}

/** The local project, including archived sessions only when the caller opens from history. */
export async function sessionHere(sessionId: string, options: { archived?: boolean } = {}): Promise<string | null> {
  const { sessionExtensionServices } = await import('../session-extension-services');
  const row = await sessionExtensionServices.sessionProject(sessionId);
  return row && (options.archived || !row.archivedAt) ? row.projectId : null;
}
