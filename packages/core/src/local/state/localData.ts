import { join } from 'node:path'

/**
 * @@@local-data - What Gugu keeps on this computer, whose it is, and where: the one list. Whatever reads, writes or moves
 * one of these takes its path from `homePath` / `dataPath`, so a name that is not listed does not compile.
 * - `HOME` is the Gugu home (GUGU_HOME). The machine has one (`~/.gugu`); an account's process has its own
 *   (`accounts/<id>/home`), into which the window carries once what the machine's had (account-home-carry.ts,
 *   window-data-carry.ts).
 * - `DATA` is the data folder (Electron's userData). The window has one; an account's process has `accounts/<id>`.
 *   An account's sessions there are named in session-layout.ts, its sign-in and locks in server/server-layout.ts and beside.
 * Whose it is:
 * - `account`: each account's own. In `HOME` it is carried, and so is a name this list does not know.
 * - `agent`: each account's own, one agent at a time: the roster says whose.
 * - `computer`: one for the computer, or the window's own; not carried.
 * - `again`: made or fetched again when it is needed; not carried.
 */
type Owner = 'account' | 'agent' | 'computer' | 'again'

export const HOME = {
  'agents.json': 'agent',
  'runtime-sessions': 'agent',

  'agent-instructions': 'account',
  'agent-questions': 'account',
  'assistant-panel-body-failures': 'account',
  'assistant-resource-state': 'account',
  backups: 'account',
  'capability-reports': 'account',
  'connection-operations': 'account',
  'expert-skills': 'account',
  'file-opened': 'account',
  'file-opened-paths': 'account',
  'file-origins': 'account',
  'file-revisions': 'account',
  'file-saved': 'account',
  'held-files.json': 'account',
  'held-files-window.json': 'account',
  'human-tool-results': 'account',
  // The command-line tools the person connected, with their sign-ins; the account's agents find them through its launchers.
  'integration-tools': 'account',
  'machine-id': 'account',
  'platform-access': 'account',
  'private-service-permissions': 'account',
  'reaped-agents.json': 'account',
  'runtime-fork-ownership': 'account',
  // One folder per sandboxed session, its engine's own config folder and records.
  'sandbox-homes': 'account',
  'skill-library': 'account',
  'task-funding': 'account',
  'taskpage-agent-archival-sync.json': 'account',
  // Every file by its content's hash, and some are nowhere else. Carried with the window's data, for its size.
  'file-store': 'account',

  // One per harness, not per account: account processes use the machine's where it is (config-root.ts @@@agent-homes-shared).
  'agent-homes': 'computer',
  // The programs Gugu installs, one copy for every account and server (managed-agent-home.ts).
  agents: 'computer',
  // Those command-line programs' own files (cli-tool-installer.ts); their sign-ins stay in `integration-tools`.
  'connector-tools': 'computer',
  'auth.json': 'computer',
  'desktop-user-data-path': 'computer',
  'device-runtime-owner.json': 'computer',
  devices: 'computer',
  // The person's scripts have the path of a bot's key.
  bots: 'computer',
  // The password vault, which only the window opens; each account has its folder in it.
  private: 'computer',
  // Read and deleted by the terminal it starts; the app clears the rest when it starts.
  'terminal-starts': 'computer',

  'acp-bridges': 'again',
  bin: 'again',
  cache: 'again',
  'capability-packages': 'again',
  'engine-pids': 'again',
  // Can run to gigabytes. The account closure counts the last three as caches too (desktop-account-closure.ts).
  'file-cache': 'again',
  attachments: 'again',
  'device-reads': 'again',
  // Not made again, but not carried whole either: each account's copies move by its records (kept-files-carry.ts).
  'project-files': 'again',
} as const satisfies Record<string, Owner>

export const DATA = {
  'acp-attachments': 'account',
  'app-inbox-sources.json': 'account',
  'app-sources': 'account',
  apps: 'account',
  'endpoints.json': 'account',
  'extension-data': 'account',
  'extension-gateway-grants.json': 'account',
  'first-run-apps.json': 'account',
  'gugu-mcp-grants.json': 'account',
  'harness-connections': 'account',
  'hook-sources.json': 'account',
  'integration-mcp-grants.json': 'account',
  // The pages of Apps and of the built-in browser: the window shows them, for whichever account is open.
  Partitions: 'account',
  'custom-model-secret.json': 'account',
  'platform-relay-secret.json': 'account',
  'platform-relay-sessions.json': 'account',
  'task-home': 'account',
  'task-host-secret.key': 'account',

  'account-keys': 'computer',
  'account-processes': 'computer',
  'account-sign-outs': 'computer',
  // Closure records of a window whose accounts run in their own processes (desktop-account-closure.ts).
  'account-closure.json': 'computer',
  accounts: 'computer',
  'accounts-before.json': 'computer',
  'app-state.json': 'computer',
  'cloud-browser': 'computer',
  'device-action-grants.json': 'computer',
  'device-free-credits.json': 'computer',
  'device-preferences.json': 'computer',
  diagnostics: 'computer',
  'error-summary-consent.json': 'computer',
  'product-failure-days': 'computer',
  'external-conversation-history': 'computer',
  'gugu-home': 'computer',
  'host-dependencies.json': 'computer',
  'installer-failures-reported': 'computer',
  'last-exit.json': 'computer',
  logs: 'computer',
  'older-session-notice.json': 'computer',
  'own-server': 'computer',
  'own-server-look.json': 'computer',
  'own-server.json': 'computer',
  'page-sign-ins': 'computer',
  'pending-app-storage': 'computer',
  'pending-error-summaries.json': 'computer',
  recordings: 'computer',
  'resource-history': 'computer',
  'resource-traces': 'computer',
  // In each `own-server/<hash>` data folder: which server it is.
  'server.json': 'computer',
  ssh: 'computer',
  'ssh-machines.json': 'computer',
  'wechat-channel': 'computer',

  // The Gugu server's pages; the desktop has none.
  AppBackgrounds: 'again',
  TaskBrowser: 'again',
  'activity.json': 'again',
  'agent-home-upgrade-profile': 'again',
  'ca-bundle.pem': 'again',
  cache: 'again',
  'canonical-path-migration.json': 'again',
  'conversion-routers': 'again',
  'extension-attachments': 'again',
  'extension-market': 'again',
  'extension-sessions': 'again',
  migrations: 'again',
  'pictures-to-scale': 'again',
  'project-kind-migration.json': 'again',
  run: 'again',
  'session-journal-export.done': 'again',
  'task-extensions': 'again',
  'task-host.pid': 'again',
  'taskpage-local-session-index.json': 'again',
  tunnel: 'again',
  'usage-sync.json': 'again',
} as const satisfies Record<string, Owner>

export type HomeName = keyof typeof HOME
export type DataName = keyof typeof DATA

export const homePath = (home: string, name: HomeName, ...rest: string[]): string => join(home, name, ...rest)
export const dataPath = (userData: string, name: DataName, ...rest: string[]): string => join(userData, name, ...rest)
