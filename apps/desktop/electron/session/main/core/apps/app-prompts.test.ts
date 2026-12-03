import { beforeEach, describe, expect, it, vi } from 'vitest';
import { promptsChangedChannel, type PromptLibrary, type PromptLibraryPrompt } from '@shared/prompt-library';
import { setSessionHostLocale } from '../host-locale';
import { promptsForApp } from './app-prompts';

const calls = vi.hoisted(() => ({
  get: vi.fn<() => Promise<PromptLibrary>>(),
  edit: vi.fn<(change: (prompts: PromptLibraryPrompt[]) => PromptLibraryPrompt[]) => Promise<PromptLibrary>>(),
  emit: vi.fn(),
}));

vi.mock('../prompt-library/service', () => ({
  promptLibraryService: { getPrompts: calls.get, editPrompts: calls.edit },
}));
vi.mock('@main/lib/events', () => ({ events: { emit: calls.emit } }));
vi.mock('./apps-root', () => ({
  appsService: () => ({
    isEnabled: (id: string) => id === 'probe',
    list: () => ({ extensions: [{
      manifest: {
        id: 'probe', name: 'Probe', defaultLocale: 'en',
        contributes: { prompts: [
          { name: 'visible', title: 'Original', prompt: 'Original text' },
          { name: 'hidden', title: 'Search hidden', prompt: 'Hidden text' },
        ] },
      },
    }] }),
  }),
}));

const personal = { id: 'personal', title: 'Search notes', prompt: 'Read notes' };

beforeEach(() => {
  calls.get.mockReset();
  calls.edit.mockReset();
  calls.emit.mockClear();
  setSessionHostLocale('en');
});

describe('App prompts through the signed-in prompt library', () => {
  it('joins personal prompts and visible App overrides with the same search', async () => {
    calls.get.mockResolvedValue({
      items: [personal, { id: 'other', title: 'Other', prompt: 'Another topic' }],
      overrides: { 'probe/visible': { title: 'Search edits', prompt: 'Edited' }, 'probe/hidden': { hidden: true } },
    });
    await expect(promptsForApp('promptsList', { query: ' SEARCH ' }, 'probe')).resolves.toEqual({
      prompts: [personal], app_prompts: [{ app: 'Probe', title: 'Search edits', prompt: 'Edited', state: 'modified' }],
    });
    expect(calls.get).toHaveBeenCalledOnce();
  });

  it('announces a write only after the library accepts it, then returns its existing reply', async () => {
    let saved = personal;
    calls.edit.mockImplementation(async (change) => {
      expect(calls.emit).not.toHaveBeenCalled();
      const items = change([personal]);
      saved = items[0];
      return { items, overrides: {} };
    });
    await expect(promptsForApp('promptsSave', { id: 'personal', title: ' Updated ', prompt: ' Updated text ' }, 'probe'))
      .resolves.toEqual({ id: 'personal', saved: true });
    expect(saved).toEqual({ id: 'personal', title: 'Updated', prompt: 'Updated text' });
    expect(calls.emit).toHaveBeenCalledWith(promptsChangedChannel, { action: 'save', prompt: saved, app: 'Probe' });
  });

  it('keeps the delete error for a missing prompt and emits nothing', async () => {
    calls.edit.mockImplementation(async (change) => ({ items: change([personal]), overrides: {} }));
    await expect(promptsForApp('promptsDelete', { id: 'missing' }, 'probe'))
      .rejects.toMatchObject({ code: 'invalid', message: 'No prompt missing: list gives the ids' });
    expect(calls.emit).not.toHaveBeenCalled();
  });
});
