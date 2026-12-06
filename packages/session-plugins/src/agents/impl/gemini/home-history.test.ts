import { describe, expect, it } from 'vitest';
import { geminiSessionBundleDescriptor } from './session-bundle';

describe('Gemini CLI upgrade history', () => {
  const root = geminiSessionBundleDescriptor.configRoot;
  it('names a chat by the first 8 characters of its id, keeps project markers, and leaves the person\'s other files', () => {
    expect(root.historySession('tmp/work/chats/session-2026-12-05T19-10-bbdf7d1b.jsonl')).toEqual({ id: 'bbdf7d1b', primary: true });
    expect(root.historySession('tmp/work/.project_root')).toBeNull();
    expect(root.historySession('projects.json')).toBeNull();
    expect(root.historySession('tmp/work/logs.json')).toEqual({ id: '', primary: false });
  });
});
