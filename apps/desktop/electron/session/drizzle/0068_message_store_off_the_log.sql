-- The message store no longer replays the account log: what it may keep follows the chat projection and the topic
-- lists. The log cursor it kept goes with its table; every stored message, range and access fact stays.
DROP TABLE `im_message_accounts`;
--> statement-breakpoint
-- An archived conversation keeps its history (I keep my seat in it and can read it): nothing reads the flag.
ALTER TABLE `im_message_chats` DROP COLUMN `archived`;
