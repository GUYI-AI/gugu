# Risky Area: PTY And Sessions

## Main Files

- Under `apps/desktop/electron/session/main/core/pty/`, see `local-pty.ts` for spawning, `pty-session-registry.ts` for ownership, `pty-env.ts` for the environment and `exit-classification.ts` for exits.
- [Local terminal provider](../../electron/session/main/core/terminals/impl/local-terminal-provider.ts) and [direct terminal connections](ssh.md) cover distinct parts of the terminal lifecycle.
- `apps/desktop/electron/session/main/core/agent-hooks/` — hook server, event enrichment, OS notifications, hook config writer

## Core Risks

- PTY cleanup and exit handling
- resize behavior
- shell quoting and Windows command wrapping
- tmux lifecycle
- provider-specific resume/session behavior
- env passthrough safety

## Rules

- use the allowlisted env passthrough model in `apps/desktop/electron/session/main/core/pty/pty-env.ts`
- do not weaken quoting or spawn behavior casually
- validate both direct spawn and shell-wrapped spawn cases when changing PTY startup logic
- confirm renderer event flow if hook/plugin payload or notification behavior changes
- On Windows, providers declaring `windowsConsoleColorFallback: screen-buffer` are wrapped inside
  the Windows spawn resolver. The launcher sets ConPTY console attributes before starting the
  already-resolved target, preserves raw `cmd.exe /d /s /c` syntax for `.cmd`/`.bat` shims, forwards
  the child exit code, and relies on closing the ConPTY session to reap the complete process tree.
