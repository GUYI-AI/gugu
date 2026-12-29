-- `own` ("use the agent's own settings") is no longer offered. Where the agent has an Ask tier, a session recorded at
-- `own` and the remembered new-session choice become Ask (`read-only`). Agents with no Ask tier keep `own`: it sets
-- nothing, as before. Pi and Antigravity have Ask in the chat panel only, so their terminal sessions keep `own` too.
-- Rows that are not JSON are left alone; their reader reports them.
UPDATE `sessions`
SET `config` = json_set(`config`, '$.permissionMode', 'read-only')
WHERE json_valid(`config`) AND json_extract(`config`, '$.permissionMode') = 'own'
  AND (`provider` IN ('claude', 'codex', 'qwen', 'copilot', 'opencode', 'kilocode', 'kiro', 'zcode', 'codebuddy', 'dsh', 'cursor', 'gemini', 'kimi')
    OR (`provider` IN ('pi', 'antigravity') AND json_extract(`config`, '$.type') = 'acp'));
--> statement-breakpoint
UPDATE `app_settings`
SET `value` = json_set(`value`, '$.lastStarted.permissionMode', 'read-only')
WHERE `key` = 'newSessionMemory' AND json_valid(`value`) AND json_extract(`value`, '$.lastStarted.permissionMode') = 'own';
