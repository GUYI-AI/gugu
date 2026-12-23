import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResumeProject } from '@shared/core/session-history/session-history';
import { continueLocalProject, importIntoGroup } from './continue-local-project';

const project: ResumeProject = {
  directory: '/work/coffee-site', name: 'coffee-site', updatedAt: 1, lastPrompt: 'shops next', lastReply: null, sessionCount: 15,
  session: { engine: 'codex', providerSessionId: 'one', title: 'Coffee', cwd: '/work/coffee-site/web', filePath: '/records/one.jsonl', updatedAt: 1, sizeBytes: 1 },
};

describe('continueLocalProject', () => {
  let calls: string[];
  const step = <T>(name: string, value: T) => vi.fn(async (..._args: unknown[]) => { calls.push(name); return value; });
  let deps: ReturnType<typeof make>;
  const make = () => ({
    createGroup: step('group', 'chat'),
    mountFolder: step('mount', undefined),
    importSession: step('import', { projectId: 'p', sessionId: 's', workingDirectory: '/work/coffee-site/web', alreadyImported: false }),
    ensureSeat: step('seat', undefined),
    archiveGroup: step('archive', undefined),
  });
  beforeEach(() => { calls = []; deps = make(); });

  it('makes one group named after the folder and brings in only the session pressed', async () => {
    expect(await continueLocalProject(project, 'mac', deps)).toEqual({ chatId: 'chat', projectId: 'p', sessionId: 's' });
    expect(calls).toEqual(['group', 'mount', 'import', 'seat']);
    expect(deps.createGroup).toHaveBeenCalledWith('coffee-site');
    expect(deps.mountFolder).toHaveBeenCalledWith({ chatId: 'chat', deviceId: 'mac', path: '/work/coffee-site' });
    expect(deps.importSession).toHaveBeenCalledWith({
      engine: 'codex', providerSessionId: 'one', title: 'Coffee', cwd: '/work/coffee-site/web', filePath: '/records/one.jsonl',
      sessionView: 'general', birthGroup: { chatId: 'chat', asTask: false, folder: { deviceId: 'mac', path: '/work/coffee-site' } },
    });
  });

  it.each(['mountFolder', 'importSession', 'ensureSeat'] as const)('leaves no group behind when %s fails', async (failing) => {
    deps[failing].mockRejectedValueOnce(new Error('no'));
    await expect(continueLocalProject(project, 'mac', deps)).rejects.toThrow('no');
    expect(deps.archiveGroup).toHaveBeenCalledWith('chat');
  });

  it('says the first failure even when the group cannot be taken back', async () => {
    deps.importSession.mockRejectedValueOnce(new Error('import'));
    deps.archiveGroup.mockRejectedValueOnce(new Error('offline'));
    const error = await continueLocalProject(project, 'mac', deps).catch((one: unknown) => one);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).message).toContain('import');
    expect((error as AggregateError).errors).toHaveLength(2);
  });

  it('brings one more old session into the same group', async () => {
    await importIntoGroup(project.session, { chatId: 'chat', folder: { deviceId: 'mac', path: project.directory } }, deps);
    expect(calls).toEqual(['import', 'seat']);
  });
});
