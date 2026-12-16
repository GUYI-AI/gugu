# Remote Development

## Trace a remote operation

1. Start with the [group and folder model](../../../../docs/design/concepts.md).
   Identify the target device before resolving the working directory.
2. Follow [renderer RPC](../../src/session/renderer/lib/ipc.ts) to the
   [machine client](../../src/session/renderer/lib/machine-clients.ts).
   The [server SSH link](../../electron/server/ssh-link.ts) carries device RPC
   when the desktop connects through SSH.
3. For an interactive terminal, trace the [direct terminal controller](../../electron/session/main/core/pty/direct-terminal/controller.ts)
   and its host-provided connection information. The session backend also has a
   [local PTY owner](../../electron/session/main/core/pty/local-pty.ts) on the executing machine.

See the [SSH guide](../risky-areas/ssh.md) for installation and prompts, and
[worktrees](worktrees.md) for workspace lifecycle scripts.

## Rules

- treat all shell construction as security-sensitive
- use shared SSH and shell-escaping helpers instead of ad hoc quoting
- confirm whether a feature is local-only before assuming parity on remote projects
