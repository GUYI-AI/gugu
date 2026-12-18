# Risky Area: SSH And Shell Escaping

## Main Files

- [Server SSH link](../../electron/server/ssh-link.ts) relays device RPC frames over the connection.
- [Machine resolver](../../electron/server/ssh-machines.ts) and [prompt handling](../../electron/server/ssh-prompts.ts) supply the desktop side of a direct terminal connection.
- [Direct terminal controller](../../electron/session/main/core/pty/direct-terminal/controller.ts) uses the host bridge. Its [connection types](../../electron/session/main/core/pty/direct-terminal/ssh-connect.ts) are shared with the host.
- See [installation](../../electron/server/ssh-install/logic.ts) for setup and [shell escaping](../../electron/foundation/shell-escape.ts) for command construction.

## Rules

- treat remote shell construction as security-sensitive
- use shared escaping and validation helpers
- do not bypass path-safety or shell validation helpers
- verify how a change affects both connection setup and command execution
