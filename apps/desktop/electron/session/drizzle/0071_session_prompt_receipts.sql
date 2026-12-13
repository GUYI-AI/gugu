-- The host's receipts of the prompts it sent belong to the session's record: a table that goes with the session row
-- (ON DELETE CASCADE) instead of loose kv keys, which no delete path removed.
CREATE TABLE `session_prompt_receipts` (
	`session_id` text NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`session_id`, `kind`, `key`),
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Keys were `<prefix><session id>:<key>`. Receipts of sessions that no longer exist are not carried over.
INSERT INTO `session_prompt_receipts` (`session_id`, `kind`, `key`, `value`)
SELECT substr(r.rest, 1, instr(r.rest, ':') - 1), r.kind, substr(r.rest, instr(r.rest, ':') + 1), r.value
FROM (
	SELECT 'prompt' AS kind, substr(`key`, 15) AS rest, `value` FROM `kv` WHERE `key` >= 'native-prompt:' AND `key` < 'native-prompt;'
	UNION ALL
	SELECT 'turns', substr(`key`, 20), `value` FROM `kv` WHERE `key` >= 'native-prompt-turn:' AND `key` < 'native-prompt-turn;'
	UNION ALL
	SELECT 'turn-id', substr(`key`, 23), `value` FROM `kv` WHERE `key` >= 'native-prompt-turn-id:' AND `key` < 'native-prompt-turn-id;'
	UNION ALL
	SELECT 'context-sent', substr(`key`, 22), `value` FROM `kv` WHERE `key` >= 'session-context-sent:' AND `key` < 'session-context-sent;'
) AS r
WHERE instr(r.rest, ':') > 1 AND substr(r.rest, 1, instr(r.rest, ':') - 1) IN (SELECT `id` FROM `sessions`);
--> statement-breakpoint
DELETE FROM `kv` WHERE (`key` >= 'native-prompt:' AND `key` < 'native-prompt;')
	OR (`key` >= 'native-prompt-turn:' AND `key` < 'native-prompt-turn;')
	OR (`key` >= 'native-prompt-turn-id:' AND `key` < 'native-prompt-turn-id;')
	OR (`key` >= 'session-context-sent:' AND `key` < 'session-context-sent;');
