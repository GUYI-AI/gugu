/**
 * The one SessionStart hook Gugu gives a harness (Claude Code, Codex): it prints what the session is told when it
 * starts, resumes or is compacted — who the agent is, who its owner is, the rules of its groups.
 *
 * The command is fixed. It names no agent and no room: it asks the Gugu MCP host behind this session's own grant
 * (`GUGU_SESSION_CONTEXT_URL`, authorized by `GUGU_SESSION_CONTEXT_AUTH`), and the host reads that agent's profile and
 * rules at that moment. The answer is already the hook output both harnesses take:
 * `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":…}}`.
 *
 * A session Gugu did not start has neither variable and the hook prints nothing. A failed read fails the hook, which
 * the harness reports; it never prints a partial or empty context in its place.
 */
export const SESSION_CONTEXT_URL_ENV = 'GUGU_SESSION_CONTEXT_URL';
export const SESSION_CONTEXT_AUTH_ENV = 'GUGU_SESSION_CONTEXT_AUTH';
/** Appended to a grant's MCP URL; the host answers it (`gugu-mcp-host.ts` SESSION_CONTEXT_SUFFIX). */
export const SESSION_CONTEXT_PATH = '/session-context';

/** The env a harness process needs for the hook, from the URL and Authorization value of Gugu's own MCP grant. */
export function sessionContextEnv(mcpUrl: string, authorization: string): Record<string, string> {
  return {
    [SESSION_CONTEXT_URL_ENV]: `${mcpUrl.replace(/\/$/, '')}${SESSION_CONTEXT_PATH}`,
    [SESSION_CONTEXT_AUTH_ENV]: /^Bearer\s/i.test(authorization) ? authorization : `Bearer ${authorization}`,
  };
}

/** POSIX shell form. stdin (the hook input) is drained either way so the harness never writes into a closed pipe. */
export const SESSION_CONTEXT_HOOK_COMMAND =
  `if [ -n "$${SESSION_CONTEXT_URL_ENV}" ] && [ -n "$${SESSION_CONTEXT_AUTH_ENV}" ]; ` +
  `then cat > /dev/null; curl -sS --fail-with-body --max-time 30 -H "Authorization: $${SESSION_CONTEXT_AUTH_ENV}" "$${SESSION_CONTEXT_URL_ENV}"; ` +
  'else cat > /dev/null; fi';

/**
 * Windows form: PowerShell, written without `$`, quotes or backslashes so Git Bash, cmd.exe and PowerShell all pass
 * it through unchanged (same constraint as the status hooks, `makeWindowsPowerShellHookCommand`).
 */
export const SESSION_CONTEXT_HOOK_COMMAND_WINDOWS =
  'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "' +
  `if (-not [Environment]::GetEnvironmentVariable('${SESSION_CONTEXT_URL_ENV}')) { exit 0 }; ` +
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
  'Set-Variable -Name ProgressPreference -Value SilentlyContinue; ' +
  `[Console]::Out.Write((Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Uri ([Environment]::GetEnvironmentVariable('${SESSION_CONTEXT_URL_ENV}')) ` +
  `-Headers @{ Authorization = [Environment]::GetEnvironmentVariable('${SESSION_CONTEXT_AUTH_ENV}') }).Content)"`;

export function sessionContextHookCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? SESSION_CONTEXT_HOOK_COMMAND_WINDOWS : SESSION_CONTEXT_HOOK_COMMAND;
}
