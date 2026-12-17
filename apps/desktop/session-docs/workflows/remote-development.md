# Remote Development

## Trace a remote operation

1. Start with the [group and folder model](../../../../docs/design/concepts.md).
   Identify the target device before resolving the working directory.
2. Follow [renderer RPC](../../src/session/renderer/lib/ipc.ts) to the
   [machine client](../../src/session/renderer/lib/machine-clients.ts).
   The [server SSH link](../../electron/server/ssh-link.ts) carries device RPC
   when the desktop connects through SSH.
3. An interactive terminal on another machine uses the same `rpc.pty`
   [controller](../../electron/session/main/core/pty/controller.ts) as a local one; its frames travel over
   that machine's [device connection](../../electron/session/main/host-ws/device-session-host.ts), which is
   the SSH connection for a machine installed over SSH. The
   [local PTY owner](../../electron/session/main/core/pty/local-pty.ts) runs on the executing machine.
   The [direct terminal controller](../../electron/session/main/core/pty/direct-terminal/controller.ts)
   only resolves direct SSH connections for port forwarding.

See the [SSH guide](../risky-areas/ssh.md) for installation and prompts, and
[worktrees](worktrees.md) for workspace lifecycle scripts.

## Rules

- treat all shell construction as security-sensitive
- use shared SSH and shell-escaping helpers instead of ad hoc quoting
- confirm whether a feature is local-only before assuming parity on remote projects
