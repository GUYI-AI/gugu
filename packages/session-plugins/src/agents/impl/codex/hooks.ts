import { isDeepStrictEqual } from 'node:util';
import { isAbsolute } from 'node:path';
import { parse, stringify } from 'smol-toml';
import type { CanonicalHookEvent } from '@gugu/session-core/agents/plugins';
import { defaultHookEventParser } from '@gugu/session-core/agents/plugins/helpers';

// Guarded and silenced for the same reasons the shared POSIX helper is (see
// session-core/agents/plugins/helpers/hooks.ts). It is session-scoped now, but pre-#2804
// builds wrote this same value into the user's global config, where it also ran for
// codex sessions gugu never started (variables absent ⇒ URL collapses to port 80).
const LEGACY_CODEX_NOTIFY_COMMAND = [
  'bash',
  '-c',
  'if [ -n "$GUGU_HOOK_PORT" ] && [ -n "$GUGU_HOOK_TOKEN" ] && [ -n "$GUGU_PTY_ID" ]; then ' +
    'curl -sf -o /dev/null -X POST ' +
    "-H 'Content-Type: application/json' " +
    '-H "X-Gugu-Token: $GUGU_HOOK_TOKEN" ' +
    '-H "X-Gugu-Pty-Id: $GUGU_PTY_ID" ' +
    '-H "X-Gugu-Event-Type: notification" ' +
    '-d "$1" ' +
    '"http://127.0.0.1:$GUGU_HOOK_PORT/hook" || true; fi',
  '_',
];

/**
 * Codex's `notify` callback is not gated by interactive hook trust. Scoping it to the
 * session gugu launched — rather than writing the user's global config.toml — keeps
 * completion tracking ours and leaves a user's own `notify` untouched.
 *
 * @@@5380 一个值,两种载法,别再各写一份。
 * app-server 那两条腿(自建 ACP 桥 / session-TUI)把它当 thread-open `config` map 的一个键送,
 * 见 `codexNotifyConfigValue`;只有**没有** config 通道的那条腿(prompt 直起 TUI)才用
 * `-c notify=…`。两者共用下面这一份命令。
 */
export function codexNotifyConfigValue(): string[] {
  return [...LEGACY_CODEX_NOTIFY_COMMAND];
}

/** `-c notify=…` 形态,供没有 thread-open `config` map 的 prompt/TUI 腿使用。 */
export function makeCodexNotifyConfigOverride(): string {
  return `notify=${JSON.stringify(codexNotifyConfigValue())}`;
}

/** The old runtime's managed overlay held only workspace trust, now provided on each invocation. */
export function isLegacyCodexTrustFile(raw: string): boolean {
  try {
    const parsed = parse(raw);
    const projects = parsed.projects;
    if (Object.keys(parsed).length !== 1 || !projects || typeof projects !== 'object' || Array.isArray(projects)) return false;
    const rows = Object.entries(projects);
    return rows.length > 0 && rows.every(([cwd, entry]: [string, unknown]) => isAbsolute(cwd)
      && entry && typeof entry === 'object' && Object.keys(entry).length === 1
      && 'trust_level' in entry && entry.trust_level === 'trusted') && stringify(parsed) === raw;
  } catch {
    return false;
  }
}

/** Remove the top-level assignment emitted by the old writer and preserve the rest of the document. */
export function stripLegacyCodexNotify(raw: string): string {
  const { notify, ...expected } = parse(raw);
  if (!isDeepStrictEqual(notify, LEGACY_CODEX_NOTIFY_COMMAND)) return raw;
  for (const match of raw.matchAll(/^[ \t]*(?:notify|'notify'|"notify")[ \t]*=.*(?:\r?\n|$)/gm)) {
    const tail = raw.slice(match.index, match.index + 4096);
    // The old value is a four-element array. An exact match also handles line-wrapped arrays.
    for (const end of tail.matchAll(/\][ \t]*(#[^\r\n]*)?(\r?\n|$)/g)) {
      const length = end.index + end[0].length;
      const replacement = end[1] ? `${end[1]}${end[2]}` : '';
      const next = raw.slice(0, match.index) + replacement + raw.slice(match.index + length);
      try {
        if (isDeepStrictEqual(parse(tail.slice(0, length)).notify, notify) && isDeepStrictEqual(parse(next), expected)) return next;
      } catch { /* Candidate is inside a string or does not end at the assignment. */ }
    }
  }
  return raw;
}

/**
 * Codex sends `{ type: 'agent-turn-complete' }` as its stop signal instead
 * of a plain 'stop' event type, and uses fixed `notification_type` values
 * in its hook payloads rather than piping JSON.
 */
function parseCodexHookEvent(eventType: string, body: Record<string, unknown>): CanonicalHookEvent {
  if (eventType === 'session-start') {
    const candidates = [body.session_id, body.resource_id, body.resourceId, body.sessionId];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return { kind: 'session', providerSessionId: candidate.trim() };
      }
    }
    return { kind: 'ignore' };
  }

  if (eventType === 'notification') {
    const nt = body.notification_type;
    if (nt === 'idle_prompt' || (typeof nt !== 'string' && body.type === 'agent-turn-complete')) {
      return { kind: 'status', type: 'stop' };
    }
    if (nt === 'permission_prompt') {
      return { kind: 'status', type: 'notification', notificationType: 'permission_prompt' };
    }
  }

  return defaultHookEventParser(eventType, body);
}

/**
 * codex 的 hook 行为只剩**解析**:回调由会话级的 `notify` 覆盖交付(见上面 `codexNotifyConfigValue`,
 * descriptor `hooks.scope = 'session'`),❌ 不挂任何往 `~/.codex/config.toml` 写的写入器(#6195)。
 */
export function buildCodexHookConfig() {
  return { parseHookEvent: parseCodexHookEvent };
}
