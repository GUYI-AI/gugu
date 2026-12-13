-- The host's receipts of the prompts it sent belong to the session's record: a table that goes with the session row
-- (ON DELETE CASCADE) instead of loose kv keys, which no delete path removed. The receipts already in kv are adopted by
-- the database's start (initialize.ts @@@legacy-receipts), which also takes those a previous build writes after a rollback.
CREATE TABLE `session_prompt_receipts` (
	`session_id` text NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`session_id`, `kind`, `key`),
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
