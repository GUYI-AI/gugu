-- A message row now carries the agents it wakes (message_row's wakes; a page read takes them with the overlays). Rows
-- stored before have none and nothing would send them again: the message cache goes once, and every conversation's next
-- open reads its newest page as for the first time. Tombstones, each conversation's view version and my agents' names
-- stay; nothing unsent is here (an unconfirmed message is never stored, the outbox is the account's repository).
DELETE FROM im_messages;
--> statement-breakpoint
DELETE FROM im_message_ranges;
