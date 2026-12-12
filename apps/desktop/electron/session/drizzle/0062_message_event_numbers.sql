-- Coverage is as of the conversation's event number it was read at (im-message-store @@@range-ev). Ranges stored
-- before conversations had event numbers are as of no number: they are dropped, and the next open reads them again.
DROP TABLE im_message_ranges;
--> statement-breakpoint
CREATE TABLE im_message_ranges (
  account_id text NOT NULL,
  chat_id text NOT NULL,
  thread_root_id text NOT NULL DEFAULT '',
  from_seq integer NOT NULL,
  to_seq integer NOT NULL,
  ev integer NOT NULL,
  PRIMARY KEY (account_id, chat_id, thread_root_id, from_seq)
);
--> statement-breakpoint
CREATE TRIGGER im_message_ranges_retired_insert
BEFORE INSERT ON im_message_ranges
WHEN EXISTS (SELECT 1 FROM im_message_retired_accounts WHERE account_id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'im_account_retired');
END;
--> statement-breakpoint
CREATE TRIGGER im_message_ranges_retired_update
BEFORE UPDATE ON im_message_ranges
WHEN EXISTS (SELECT 1 FROM im_message_retired_accounts WHERE account_id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'im_account_retired');
END;
--> statement-breakpoint
-- My own view of each conversation's version (open_chat's view_v) its rows were read at; null until the next open.
ALTER TABLE im_message_chats ADD COLUMN view_v integer;
--> statement-breakpoint
-- What only this account sees about a message, kept by message id apart from the row every reader shares: which of
-- my agents sent it. It may arrive before the row and is folded onto it when read.
CREATE TABLE im_message_overlays (
  account_id text NOT NULL,
  chat_id text NOT NULL,
  message_id text NOT NULL,
  agent_sender text NOT NULL,
  PRIMARY KEY (account_id, message_id)
);
--> statement-breakpoint
CREATE INDEX im_message_overlays_chat ON im_message_overlays(account_id, chat_id);
--> statement-breakpoint
CREATE TRIGGER im_message_overlays_retired_insert
BEFORE INSERT ON im_message_overlays
WHEN EXISTS (SELECT 1 FROM im_message_retired_accounts WHERE account_id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'im_account_retired');
END;
--> statement-breakpoint
CREATE TRIGGER im_message_overlays_retired_update
BEFORE UPDATE ON im_message_overlays
WHEN EXISTS (SELECT 1 FROM im_message_retired_accounts WHERE account_id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'im_account_retired');
END;
