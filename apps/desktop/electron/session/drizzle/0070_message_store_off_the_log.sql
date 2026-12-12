-- The message store no longer replays the account log: what it may keep follows the list's cells and the topic
-- lists. The log cursor it kept goes with its table; every stored message and range stays.
DROP TABLE `im_message_accounts`;
--> statement-breakpoint
-- Whether a conversation may still be read is decided before it is said to the store, which keeps no seat of its own.
DROP INDEX `im_message_chats_source`;
--> statement-breakpoint
ALTER TABLE `im_message_chats` DROP COLUMN `archived`;
--> statement-breakpoint
ALTER TABLE `im_message_chats` DROP COLUMN `own_member`;
--> statement-breakpoint
ALTER TABLE `im_message_chats` DROP COLUMN `membership_revoked`;
--> statement-breakpoint
ALTER TABLE `im_message_chats` DROP COLUMN `membership_revision`;
--> statement-breakpoint
ALTER TABLE `im_message_chats` DROP COLUMN `chat_revision`;
--> statement-breakpoint
CREATE INDEX `im_message_chats_source` ON `im_message_chats` (`account_id`,`source_chat_id`);
