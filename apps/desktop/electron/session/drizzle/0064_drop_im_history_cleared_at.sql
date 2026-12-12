-- A conversation's history is no longer cleared on the server, so the local store keeps no cleared boundary.
ALTER TABLE `im_message_chats` DROP COLUMN `history_cleared_at`;
