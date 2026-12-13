import { describe, expect, it } from 'vitest';
import { acpStartInputFor } from './acp-start-input';

type SessionRow = Parameters<typeof acpStartInputFor>[0];

const row = (fields: Record<string, unknown>): SessionRow => fields as unknown as SessionRow;

describe('acpStartInputFor', () => {
  it('builds the start input from the session record plus the resolved workspace', () => {
    const input = acpStartInputFor(row({
      id: 's1',
      projectId: 'p1',
      providerId: 'claude',
      providerSessionId: 'native-1',
      startupOrigin: 'chat-page',
      initialMessageId: 'm1',
      taskChatId: 'c1',
      model: 'opus',
      effort: 'high',
      permissionMode: 'full-access',
    }), 'w1', '/repo');

    expect(input).toStrictEqual({
      sessionId: 's1',
      projectId: 'p1',
      providerId: 'claude',
      workspaceId: 'w1',
      cwd: '/repo',
      providerSessionId: 'native-1',
      startupOrigin: 'chat-page',
      initialMessageId: 'm1',
      taskChatId: 'c1',
      model: 'opus',
      effort: 'high',
      permissionMode: 'full-access',
    });
  });

  it('nulls the absent native session, model and effort, and leaves the first-turn origin keys out', () => {
    const input = acpStartInputFor(row({ id: 's2', projectId: 'p2', providerId: 'codex', permissionMode: 'edit' }), 'w2', '/other');

    expect(input).toStrictEqual({
      sessionId: 's2',
      projectId: 'p2',
      providerId: 'codex',
      workspaceId: 'w2',
      cwd: '/other',
      providerSessionId: null,
      model: null,
      effort: null,
      permissionMode: 'edit',
    });
    expect(Object.keys(input)).not.toContain('startupOrigin');
    expect(Object.keys(input)).not.toContain('initialMessageId');
    expect(Object.keys(input)).not.toContain('taskChatId');
  });

  it('refuses a record without a permission tier instead of guessing one', () => {
    expect(() => acpStartInputFor(row({ id: 's3', projectId: 'p3', providerId: 'claude' }), 'w3', '/repo'))
      .toThrow('This session has no permission tier recorded');
  });
});
