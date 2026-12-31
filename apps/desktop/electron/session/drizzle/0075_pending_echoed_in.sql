-- The turn of the session's history that shows a message left failed or unknown. Rows stored before have none: they are looked
-- for once, when their session is opened.
ALTER TABLE `session_pending` ADD `echoed_in` text;
