import { describe, expect, it } from 'vitest';
import { ComposerDraft } from './composer-drafts';

describe('ComposerDraft', () => {
  it('keeps the picked view and folder across a failed send and drops them once the task exists', () => {
    const draft = new ComposerDraft();
    const folder = { deviceId: 'this-device', folder: { projectId: 'p1', workspaceId: 'ws-p1', path: '/work/notes' } };
    draft.setSessionView('code');
    draft.setFolderSelection(folder as NonNullable<ComposerDraft['folderSelection']>);
    draft.restore(draft.take(), true);
    expect(draft.sessionView).toBe('code');
    expect(draft.folderSelection).toBe(folder);
    draft.completeHandoff();
    expect(draft.sessionView).toBeNull();
    expect(draft.folderSelection).toBeUndefined();
  });
});
