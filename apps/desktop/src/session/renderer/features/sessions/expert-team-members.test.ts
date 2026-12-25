import { expect, it } from 'vitest';
import type { CreateSessionParams } from '@shared/core/sessions/create-session';
import type { Expert } from '@/lib/experts';
import { teamMemberCreation } from './expert-team-members';

const expert = (id: string, values: Partial<Expert> = {}): Expert => ({
  id, kind: 'expert', name: id, profession: 'Role', category: 'engineering', description: '', tags: [], quickPrompts: [],
  summary: null, avatar: null, teamLeadId: null, teamMemberIds: [], mine: false, marketId: null, installedVersion: null, market: null, localized: {}, ...values,
});
const team = expert('launch', { kind: 'team', teamLeadId: 'reviewer', teamMemberIds: ['tester'] });
const lead = (initialSession: Record<string, unknown>) => ({
  projectId: 'project',
  sessionConfig: { version: '1', name: 'Ship today', initialSession },
  workspaceConfig: { kind: 'project-dir' },
  birthGroup: { chatId: 'group', asTask: true, folder: { deviceId: 'mac', path: '/work' } },
  birthExpert: { expertId: 'reviewer', teamId: 'launch' },
}) as unknown as CreateSessionParams;

it('a member is one more agent in the lead\'s group and folder, an ordinary seat, carrying its own expert in the team', () => {
  const member = teamMemberCreation(lead({ type: 'acp', id: 'lead-id', provider: 'claude', initialQueue: [{ text: 'ship it' }],
    initialMessageId: 'card', taskChatId: 'group', startupOrigin: 'session-page' }), team, expert('tester'), 'member-id', 'introduce yourself');
  // The lead's words and card stay the lead's: the member's first turn is its own introduction.
  expect(member.sessionConfig.initialSession).toEqual({ type: 'acp', id: 'member-id', provider: 'claude', startupOrigin: 'session-page', title: 'tester',
    initialQueue: [{ text: 'introduce yourself', origin: 'manual' }] });
  expect(member.birthGroup).toEqual({ chatId: 'group', asTask: false, folder: { deviceId: 'mac', path: '/work' } });
  expect(member.birthExpert).toEqual({ expertId: 'tester', teamId: 'launch' });
});

it('a terminal session takes the introduction as its first prompt', () => {
  const member = teamMemberCreation(lead({ type: 'pty', id: 'lead-id', initialPrompt: 'ship it' }), team, expert('tester'), 'member-id', 'hi');
  expect(member.sessionConfig.initialSession).toEqual({ type: 'pty', id: 'member-id', title: 'tester', initialPrompt: 'hi' });
});
