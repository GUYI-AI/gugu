import { createHash } from 'node:crypto';
import type { SessionCapabilityBundle } from '../capabilities/session-bundle-materialization';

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

/** Harnesses whose SessionStart hook reads the session context itself, on start, resume and compaction. */
export const SESSION_CONTEXT_BY_HOOK: ReadonlySet<string> = new Set(['claude', 'codex']);

/**
 * Every other harness has no SessionStart hook: the host reads the same context once when it opens the session. These
 * take it in their system prompt, as `SessionCapabilityBundle.sessionContext`. Antigravity's hook events are
 * PreToolUse, PostToolUse, PreInvocation, PostInvocation and Stop only (antigravity.google/docs/hooks); its ACP server
 * takes the text as `_meta.antigravity.systemPrompt.append` (advertised by `initialize` since 1.5.x). The rest get it
 * after their identity block, through whatever carries their prompt blocks.
 */
export const SESSION_CONTEXT_IN_SYSTEM_PROMPT: ReadonlySet<string> = new Set(['antigravity']);

/** The bundle a harness without the hook opens with, once the host has read its session context. */
export function withSessionContext<T extends SessionCapabilityBundle>(harness: string, bundle: T, sessionContext: string | undefined): T {
  if (SESSION_CONTEXT_BY_HOOK.has(harness)) throw new Error(`session context: ${harness} reads it through its SessionStart hook`);
  if (!sessionContext) return bundle;
  if (SESSION_CONTEXT_IN_SYSTEM_PROMPT.has(harness)) return { ...bundle, sessionContext };
  return { ...bundle, promptBlocks: { ...bundle.promptBlocks, identity: `${bundle.promptBlocks.identity ?? ''}${sessionContext}\n` } };
}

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

/**
 * The hook as a Codex thread's own (session-flag) config, trusted for exactly this command.
 *
 * Codex runs an unmanaged hook only once its `hooks.state.<key>.trusted_hash` matches the hook's hash, so the hash is
 * stated with it. Both follow codex-rs/hooks discovery (rust-v0.145.0 … rust-v0.174.0; measured on 0.174.0, where
 * `hooks/list` reports this hash as `currentHash` with `trustStatus: trusted`): the key is
 * `<layer path>:session_start:<group>:<handler>`, the session-flag layer's path is `/<session-flags>/config.toml`, and
 * the hash is `sha256:` over the key-sorted JSON of `{event_name, hooks: [handler]}`, the handler normalized to its
 * effective command and timeout (600 s default). Should Codex hash differently, the hook stays untrusted and does not
 * run: the agent then cannot say its group's rules.
 */
export function codexSessionContextHooks(platform: NodeJS.Platform = process.platform) {
  const command = sessionContextHookCommand(platform);
  const layer = platform === 'win32' ? 'C:\\<session-flags>\\config.toml' : '/<session-flags>/config.toml';
  return {
    SessionStart: [{ hooks: [{ type: 'command', command, timeout: 600 }] }],
    state: { [`${layer}:session_start:0:0`]: { trusted_hash: codexSessionStartHookHash(command) } },
  };
}

/** Codex's trust hash of a SessionStart command hook with no matcher and the default timeout. */
export function codexSessionStartHookHash(command: string): string {
  const identity = canonicalJson({ event_name: 'session_start', hooks: [{ type: 'command', command, timeout: 600, async: false }] });
  return `sha256:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson((value as Record<string, unknown>)[key])]));
  }
  return value;
}
