import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * @@@account-sessions-guard - sessions are shown to a person only through account-sessions.ts. A file that reads the
 * `sessions` table directly is listed here with how many such reads it has and why they are not for a person's eyes;
 * a new direct read anywhere fails this test. Showing sessions to someone (a list, a count, a name, a transcript, by id
 * from a client) goes through `accountSessions` / `accountSessionsSql` / `requireAccountSession` instead.
 *
 * Why categories:
 * - by-id: one session the caller already holds — its runtime, its own agent, or an id a client got from a gated list;
 *   the client entry points that take ids refuse another account's first (sessions/controller.ts,
 *   session-timeline/controller.ts, `onAccountSessions`).
 * - host: this computer's own bookkeeping across every session it hosts (status, reclaim, presence, archival journal,
 *   indexes); nothing of it is listed to a person.
 * - maintenance: migrations, boot repair and one-shot upgrades over every row.
 * - owner: the ownership write side and the settlement that gives each session its owner.
 * - computer: a fact about the computer's folders or native files, which every account on it shares.
 */
const ACROSS_ACCOUNTS: Record<string, [reads: number, why: string]> = {
  'account-closure/retained-items.ts': [1, 'computer: whether any session history remains on this computer when an account closes'],
  'session/main/boot-prepare.ts': [1, 'maintenance: boot repair of one session by id'],
  'session/main/core/activity/journal.ts': [1, 'host: names of the sessions a page of events is about; activity/actions.ts keeps only the viewer\'s'],
  'session/main/core/acp/runtime-process/resource-session-labels.ts': [1, 'host: names of the sessions whose processes this computer runs'],
  'session/main/core/agent-hooks/agent-hook-service.ts': [3, 'by-id: the hooked session, and which session already holds a native session id'],
  'session/main/core/agent-hooks/event-enricher.ts': [1, 'by-id: the session a hook event came from'],
  'session/main/core/agent-hooks/notification.ts': [1, 'by-id: the session a notification is about'],
  'session/main/core/agent-hooks/presence-interrupt.ts': [1, 'host: native session ids of every hosted session, to match terminal presence'],
  'session/main/core/agent-status/agent-status-writer.ts': [4, 'host: the status of every hosted session (published per bound agent)'],
  'session/main/core/agent-status/error-notice.ts': [1, 'by-id: the session an error is about'],
  'session/main/core/agents/agent-homes.ts': [2, 'computer: which native sessions in a harness home Gugu already runs'],
  'session/main/core/agents/codex-native-history.ts': [1, 'computer: native Codex sessions Gugu already runs, kept out of the import list'],
  'session/main/core/agents/context-threshold.ts': [1, 'by-id: the running session\'s model'],
  'session/main/core/agents/custom-model-migration.ts': [2, 'maintenance: one-shot custom model migration over every row'],
  'session/main/core/agents/custom-models.ts': [3, 'by-id and maintenance: a session\'s model; sessions still on a removed model'],
  'session/main/core/agents/harness-connections.ts': [1, 'by-id: the session a harness connects for'],
  'session/main/core/automations/actions/deliverToAgent.ts': [1, 'by-id: the session an automation delivers to'],
  'session/main/core/automations/app-agent-schedules.ts': [1, 'by-id: the session an App schedule belongs to'],
  'session/main/core/automations/automations-service.ts': [4, 'by-id: the run session of an automation reached from the account\'s list'],
  'session/main/core/automations/repo.ts': [4, 'by-id: the run session of an automation run'],
  'session/main/core/projects/operations/assistant-project-cleanup.ts': [2, 'maintenance: retiring the assistant project and its bound session'],
  'session/main/core/projects/operations/deleteProject.ts': [2, 'computer: removing a folder from this computer archives every session in it'],
  'session/main/core/projects/operations/getProjects.ts': [1, 'computer: a project (a folder here) stays listed while any session lives in it'],
  'session/main/core/projects/operations/project-folders.ts': [1, 'computer: whether a folder is used by another project\'s sessions'],
  'session/main/core/projects/operations/session-directory-workspace.ts': [1, 'by-id: the session a directory workspace is made for'],
  'session/main/core/pull-requests/controller.ts': [1, 'by-id: the session\'s branch, after requireAccountSession'],
  'session/main/core/search/search-service.ts': [2, 'host: keeping the search index current; results are read through the gate'],
  'session/main/core/search/session-turn-matches.ts': [1, 'host: the turn index match; hits are filtered by shownSessionIds'],
  'session/main/core/session-extension-services.ts': [2, 'by-id: the session an App acts on'],
  'session/main/core/session-history/legacy-dm-binding.ts': [1, 'by-id: checked against the owner the caller passes'],
  'session/main/core/session-import/codex-tasks.ts': [2, 'computer: a native session is imported once on this computer'],
  'session/main/core/session-import/import-local-session.ts': [1, 'computer: a native session is imported once on this computer'],
  'session/main/core/session-index/background.ts': [1, 'host: which sessions the turn index covers'],
  'session/main/core/session-index/worker.ts': [1, 'host: which sessions the turn index covers'],
  'session/main/core/session-timeline/create-session.ts': [1, 'by-id: starting the session just created'],
  'session/main/core/session-timeline/remote-open-external-wiring.ts': [1, 'by-id: the session a remote open names'],
  'session/main/core/session-timeline/service.ts': [4, 'by-id and host: one session\'s summary or binding; busy reading for a version switch'],
  'session/main/core/session-timeline/session-model-menu.ts': [1, 'by-id: the session\'s model menu'],
  'session/main/core/session-timeline/session-project-locations.ts': [1, 'by-id: where the given sessions\' projects are'],
  'session/main/core/session-timeline/session-rows.ts': [1, 'by-id: readSessionRow; lists use readAccountSessionRows'],
  'session/main/core/sessions/agent-display-name.ts': [1, 'by-id: the session\'s name'],
  'session/main/core/sessions/archiveSession.ts': [4, 'by-id: archive and restore of a session the controller let through'],
  'session/main/core/sessions/fork-capture.ts': [4, 'host: native forks of a session, captured into its project'],
  'session/main/core/sessions/getSessions.ts': [1, 'host: getSessions finds rows by id inside the host; getAccountSessions is what clients list'],
  'session/main/core/sessions/host-activity.ts': [1, 'host: whether the given sessions are live'],
  'session/main/core/sessions/host-model-selection.ts': [1, 'by-id: the session\'s model'],
  'session/main/core/sessions/install-idle-reclaim.ts': [2, 'host: idle reclaim of the sessions this computer runs'],
  'session/main/core/sessions/live-model-switch.ts': [1, 'by-id: the session\'s config'],
  'session/main/core/sessions/mark-provider-session-missing.ts': [2, 'by-id: the session whose native record is missing'],
  'session/main/core/sessions/native-conversation-inbox.ts': [2, 'by-id: the session\'s conversation read state'],
  'session/main/core/sessions/native-publication-journal.ts': [1, 'by-id: the session a publication is for'],
  'session/main/core/sessions/never-run-session.ts': [1, 'by-id: whether the session ever ran'],
  'session/main/core/sessions/orchestration/activity-link.ts': [1, 'by-id: the calling session\'s config'],
  'session/main/core/sessions/orchestration/child-session.ts': [2, 'by-id: the child session just made'],
  'session/main/core/sessions/orchestration/message-delivery.ts': [1, 'by-id: the recipient\'s state, after allSessionRows(viewer) resolved it'],
  'session/main/core/sessions/orchestration/rows.ts': [3, 'by-id: the calling session, and which of the given ids exist'],
  'session/main/core/sessions/owner-notifications.ts': [2, 'by-id: the session a notification is for'],
  'session/main/core/sessions/password-beta-presentation.ts': [3, 'by-id: the bound session; candidates filtered by its agent\'s owner'],
  'session/main/core/sessions/permanently-delete-session.ts': [4, 'by-id: deleting sessions the controller let through'],
  'session/main/core/sessions/pty-turn-ends.ts': [1, 'by-id: the terminal session\'s record'],
  'session/main/core/sessions/record-context-usage.ts': [2, 'by-id: the running session\'s context usage'],
  'session/main/core/sessions/record-live-session-setting.ts': [1, 'by-id: the session\'s config'],
  'session/main/core/sessions/record-unstarted-session-choice.ts': [1, 'by-id: the session\'s config'],
  'session/main/core/sessions/renameSession.ts': [2, 'by-id and maintenance: one rename; adopting legacy titles once'],
  'session/main/core/sessions/sendMessage.ts': [1, 'by-id: the session the controller let through'],
  'session/main/core/sessions/session-archival.ts': [4, 'host: the archival journal, synchronized per bound agent and its owner'],
  'session/main/core/sessions/session-birth-group.ts': [3, 'by-id: the chat a session was born in'],
  'session/main/core/sessions/session-conversation-read.ts': [2, 'by-id: the session\'s read journal'],
  'session/main/core/sessions/session-deferred-messages.ts': [3, 'by-id: messages waiting for a session'],
  'session/main/core/sessions/session-family.ts': [3, 'host: the parent graph; a child always has its parent\'s owner'],
  'session/main/core/sessions/session-journal-export.ts': [1, 'by-id: one session\'s turns'],
  'session/main/core/sessions/session-journal.ts': [1, 'by-id: the session\'s provider'],
  'session/main/core/sessions/session-life-creation.ts': [1, 'by-id: the session being created'],
  'session/main/core/sessions/session-model-name.ts': [1, 'by-id: the session\'s model'],
  'session/main/core/sessions/session-name.ts': [1, 'host: default names stay unique on this computer'],
  'session/main/core/sessions/session-owner.ts': [3, 'owner: the ownership write side'],
  'session/main/core/sessions/session-pending.ts': [6, 'host: sessions with pending input'],
  'session/main/core/sessions/session-pin-write.ts': [1, 'by-id: the session the controller let through'],
  'session/main/core/sessions/session-record-location.ts': [1, 'by-id: where the session\'s native record is'],
  'session/main/core/sessions/session-reload.ts': [6, 'by-id: the reloading session\'s config'],
  'session/main/core/sessions/session-reported-model.ts': [1, 'by-id: the session\'s reported model'],
  'session/main/core/sessions/session-row-in-project.ts': [1, 'by-id: the session in its project'],
  'session/main/core/sessions/session-row-readers.ts': [1, 'by-id: rows of the project a resolved session is in; allSessionRows takes a viewer'],
  'session/main/core/sessions/session-service.ts': [1, 'by-id: the session being started'],
  'session/main/core/sessions/session-tombstones.ts': [1, 'by-id: whether the session was deleted'],
  'session/main/core/sessions/session-transport-stop.ts': [1, 'by-id: the session being stopped'],
  'session/main/core/sessions/set-session-mcp-servers.ts': [2, 'by-id: the session\'s config'],
  'session/main/core/sessions/sidebar-pin-upgrade.ts': [1, 'maintenance: one-shot pin upgrade'],
  'session/main/core/sessions/subscription-migration.ts': [2, 'by-id: the session being migrated'],
  'session/main/core/sessions/subscription-switch.ts': [1, 'host: sessions on a subscription being switched'],
  'session/main/core/sessions/switched-model-memory.ts': [1, 'by-id: the session\'s model'],
  'session/main/core/usage/model-source-recorder.ts': [1, 'host: which native session belongs to which session; usage itself is read through the gate'],
  'session/main/core/usage/run-interval-recorder.ts': [2, 'host: run intervals of the sessions this computer runs'],
  'session/main/core/workspaces/workspace-bootstrap-service.ts': [2, 'by-id: the session a workspace is prepared for'],
  'session/main/db/initialize.ts': [1, 'maintenance: database initialization'],
  'session/main/migrations/session-naming/index.ts': [1, 'maintenance: migration'],
  'session/main/migrations/task-to-session/index.ts': [1, 'maintenance: migration'],
  'sessionpage/password-beta-delivery.ts': [2, 'by-id: the bound session'],
};

const ROOT = resolve(__dirname, '../../../..');
const GATE = 'session/main/core/sessions/account-sessions.ts';
const DIRECT_READ = /\.from\(\s*sessions\s*\)|Join\(\s*sessions\s*,|\b(?:FROM|JOIN)\s+sessions\b(?!_)/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
    return entry.name.endsWith('.ts') && !entry.name.includes('.test.') ? [path] : [];
  });
}

describe('sessions are shown to a person only through account-sessions.ts', () => {
  const reads = new Map(sources(ROOT).flatMap((path) => {
    const count = readFileSync(path, 'utf8').match(DIRECT_READ)?.length ?? 0;
    return count ? [[relative(ROOT, path), count] as const] : [];
  }));

  it('reads the sessions table directly only where it says why', () => {
    const unexplained = [...reads].filter(([file, count]) => file !== GATE && ACROSS_ACCOUNTS[file]?.[0] !== count)
      .map(([file, count]) => `${file}: ${count} direct read(s), listed ${ACROSS_ACCOUNTS[file]?.[0] ?? 0}`);
    expect(unexplained, 'use accountSessions(viewer) / requireAccountSession, or list the read here with why').toEqual([]);
  });

  it('lists no file that no longer reads it', () => {
    expect(Object.keys(ACROSS_ACCOUNTS).filter((file) => !reads.has(file))).toEqual([]);
  });

  it('finds the reads it guards', () => {
    expect(reads.get(GATE)).toBeGreaterThan(0);
  });
});
