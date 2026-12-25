import { describe, expect, it } from 'vitest';
import { ComposerDraft, composerDrafts } from './composer-drafts';

describe('ComposerDraft', () => {
  it('keeps the picked view, permission and folder across a failed send and drops them once the task exists', () => {
    const draft = new ComposerDraft();
    const folder = { deviceId: 'this-device', folder: { projectId: 'p1', workspaceId: 'ws-p1', path: '/work/notes' } };
    draft.setSessionView('code');
    draft.setPermissionMode('read-only');
    draft.setFolderSelection(folder as NonNullable<ComposerDraft['folderSelection']>);
    const sent = draft.take();
    draft.restore(sent, true);
    expect(draft.sessionView).toBe('code');
    expect(draft.permissionMode).toBe('read-only');
    expect(draft.folderSelection).toBe(folder);
    draft.completeHandoff(sent.picks);
    expect(draft.sessionView).toBeNull();
    expect(draft.permissionMode).toBeNull();
    expect(draft.folderSelection).toBeUndefined();
  });

  it('keeps what is picked for the next task while the sent one is still being created', () => {
    const draft = new ComposerDraft();
    const folder = (path: string) => ({ deviceId: 'this-device', folder: { projectId: path, workspaceId: path, path } }) as NonNullable<ComposerDraft['folderSelection']>;
    draft.setSessionView('general');
    draft.setPermissionMode('full-access');
    draft.setFolderSelection(folder('/work/one'));
    const sent = draft.take();
    const next = folder('/work/two');
    draft.setSessionView('code');
    draft.setPermissionMode('read-only');
    draft.setFolderSelection(next);
    draft.completeHandoff(sent.picks);
    expect(draft.picks).toEqual({ sessionView: 'code', permissionMode: 'read-only', folderSelection: next });
  });
});

describe('composerDrafts', () => {
  it('keeps nothing typed for the next account once the page’s account goes', () => {
    composerDrafts.set('new-session', 'unsent words');
    composerDrafts.set('project-new:one', 'more words');

    composerDrafts.discardAll();

    expect(composerDrafts.get('new-session')).toBe('');
    expect(composerDrafts.get('project-new:one')).toBe('');
  });
});
