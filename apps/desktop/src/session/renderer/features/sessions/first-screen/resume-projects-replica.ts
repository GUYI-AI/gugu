import { replica } from '@/lib/replica';
import { rpc } from '@renderer/lib/ipc';
import { FIRST_SCREEN_CARDS } from './first-screen-model';

/** The projects this computer's Claude Code / Codex last worked in, asked again while some transcripts are unread. */
export const resumeProjectsOfThisComputer = replica({
  name: 'first-screen-resume-projects',
  scope: 'account',
  networkMode: 'always',
  read: () => rpc.sessionHistory.resumeProjects({ limit: FIRST_SCREEN_CARDS }),
  refreshEvery: (page) => (page && page.pending > 0 && page.projects.length < FIRST_SCREEN_CARDS ? 1_000 : false),
});
