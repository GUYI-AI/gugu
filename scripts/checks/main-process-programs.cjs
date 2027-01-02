// @@@start-off-main - The app's main process runs a program to its end through `runProgram` (electron/foundation/run-program.ts):
// Windows may hold the thread that creates a process for up to half a minute. These files start one themselves; each says why.
// Remove a file from the list when it no longer does (tests/unit/scripts/mainProcessPrograms.test.ts).
const LIVES = 'keeps the program and talks to it: its pipes belong to this thread'
const SYSTEM = 'a program that comes with the operating system, or git or ssh: Windows has run it before'
const SERVER = 'the Gugu server command line or its service: no window to hold'
const APP = 'the program is the app itself, already running'
const ON_REQUEST = 'runs a downloaded tool only when the person asks for it, never at startup; can move to runProgram'
const reasons = {
  [LIVES]: [
    'foundation/worker-request.ts',
    'device-actions/native/mac-helper-client.ts',
    'server/tunnel-endpoint.ts',
    'server/tunnel-machines.ts',
    'server/turn-relay.ts',
    'session/main/core/agents/conversion-router.ts',
    'session/main/core/agents/harness-model-catalog.ts',
    'session/main/core/browser/server-session-browser.ts',
    'session/main/core/mcp/owned-stdio-transport.ts',
    'session/main/core/pty/direct-terminal/port-forward-controller.ts',
    'sessionpage/codex-app-server-delivery.ts',
    'sessionpage/droid-daemon-session-delivery.ts',
    'sessionpage/opencode-serve-attach-transport.ts',
    'sessionpage/password-run-exec.ts',
  ],
  [SYSTEM]: [
    'device-actions/mac-scripts.ts',
    'foundation/enginePidReap.ts',
    'macDmgUpdater.ts',
    'model-access.ts',
    'shellPath.ts',
    'server/ssh-host-key-recovery.ts',
    'server/ssh-install/ipc.ts',
    'server/ssh-install/system.ts',
    'server/ssh-key-install.ts',
    'server/ssh-link-ipc.ts',
    'server/ssh-link.ts',
    'server/ssh-machines.ts',
    'server/ssh-sign-in-state.ts',
    'server/ssh-uninstall-ipc.ts',
    'session/main/core/agents/claude-retired-accounts.ts',
    'session/main/core/app/service.ts',
    'session/main/core/app/utils.ts',
    'session/main/core/apps/app-forks.ts',
    'session/main/core/execution-context/local-execution-context.ts',
    'session/main/core/integrations/cli/cli-managed-products.ts',
    'session/main/core/projects/operations/read-folder-branch.ts',
    'session/main/core/pty/persist-dropped-blob.ts',
    'session/main/core/runtime/runtime-manager.ts',
    'session/main/core/utils/exec.ts',
    'session/main/utils/shellEnv.ts',
  ],
  [SERVER]: [
    'server/frpc-runner.ts',
    'server/managed-host/state.ts', // OS keyring CLI reads the enrollment secret from stdin, never argv.
    'server/run-script.ts',
    'server/server-account-lock.ts',
    'server/server-keeper.ts',
    'server/server-layout.ts',
    'server/server-locale.ts',
    'server/server-selftest.ts',
    'server/server-service.ts',
    'server/server-updater.ts',
  ],
  [APP]: ['account-process/account-processes.ts', 'session/headless/electron-shim.ts', 'sessionpage/computer-repl.ts', 'foundation/engine-downloader.ts'],
  [ON_REQUEST]: [
    'session/main/core/integrations/cli/cli-credentials.ts',
    'session/main/core/integrations/cli/cli-login.ts',
    'session/main/core/integrations/cli/cli-tool-installer.ts',
    'session/main/core/integrations/cli/feishu-login.ts',
  ],
  'tmux, the first time only, about 1.6 s on Windows; to move': ['session/main/core/pty/tmux-backend-deps.ts'],
  'runs git in a worker thread of its own': ['session/main/core/git/status/worker.ts'],
}
const root = 'apps/desktop/electron/'
const message = 'Run a program with runProgram (electron/foundation/run-program.ts): starting one here holds the main thread. A real exception goes in scripts/checks/main-process-programs.cjs with its reason.'
module.exports = {
  reasons,
  files: Object.values(reasons).flat().map((file) => root + file),
  gates: [
    { name: '@gugu/core/local/childProcess', importNames: ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'], message },
    { name: '@gugu/session-core/exec', importNames: ['spawnOwnedChild', 'execInProcessGroup', 'createBoundExec'], message },
  ],
}
