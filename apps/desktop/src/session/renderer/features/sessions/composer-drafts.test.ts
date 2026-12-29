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
    draft.setSandbox(true);
    draft.setFolderSelection(folder('/work/one'));
    const sent = draft.take();
    const next = folder('/work/two');
    draft.setSessionView('code');
    draft.setPermissionMode('read-only');
    draft.setSandbox(false);
    draft.setFolderSelection(next);
    draft.completeHandoff(sent.picks);
    expect(draft.picks).toEqual({ sessionView: 'code', permissionMode: 'read-only', sandbox: false, folderSelection: next });
  });
});

describe('composerDrafts', () => {
  it('keeps nothing typed for the next account once the page’s account goes', () => {
    composerDrafts.set('new-session', 'unsent words');
    composerDrafts.set('project-new:one', 'more words');

    composerDrafts.leaveAccount(null);
    composerDrafts.returnTo('b');
    expect([composerDrafts.get('new-session'), composerDrafts.get('project-new:one')]).toEqual(['', '']);

    // Signed out with its page already away, as from the login page: nothing is kept for its own return either.
    composerDrafts.set('new-session', 'b’s words');
    composerDrafts.leaveAccount('b');
    composerDrafts.forgetAccount('b');
    composerDrafts.returnTo('b');
    expect(composerDrafts.get('new-session')).toBe('');
  });

  it('has an account’s own again when it is shown again after another, but for what was being sent', () => {
    composerDrafts.returnTo('a');
    composerDrafts.set('new-session', 'a’s words');
    composerDrafts.set('project-new:one', 'on their way');
    composerDrafts.forKey('project-new:one').setCreating(true);

    composerDrafts.leaveAccount('a');
    composerDrafts.returnTo('b');
    expect([composerDrafts.get('new-session'), composerDrafts.get('project-new:one')]).toEqual(['', '']);
    composerDrafts.set('new-session', 'b’s words');

    composerDrafts.leaveAccount('b');
    composerDrafts.returnTo('a');
    expect([composerDrafts.get('new-session'), composerDrafts.get('project-new:one')]).toEqual(['a’s words', '']);
    composerDrafts.leaveAccount(null);
    composerDrafts.returnTo('b');
    expect(composerDrafts.get('new-session')).toBe('b’s words');
    composerDrafts.leaveAccount(null);
  });
});
