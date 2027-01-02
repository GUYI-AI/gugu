-- Preserve the bell's existing cursor. New notifications have their own sequence and are never activity sources.
CREATE TABLE `notification_feed` (
  `seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `event_id` text NOT NULL UNIQUE,
  `at` integer NOT NULL,
  `data` text NOT NULL
);
--> statement-breakpoint
INSERT INTO notification_feed(seq, event_id, at, data)
SELECT seq, event_id, COALESCE(occurred_at, observed_at), json_remove(data, '$.project_id')
FROM activity_events WHERE kind = 'agent.status' AND json_extract(data, '$.status') IN ('error', 'needs_user');
--> statement-breakpoint
UPDATE sqlite_sequence SET seq = COALESCE((SELECT MAX(seq) FROM activity_events), 0) WHERE name = 'notification_feed';
