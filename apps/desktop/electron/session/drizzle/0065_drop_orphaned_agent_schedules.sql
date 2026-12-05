-- An Agent's own schedule (agent_session_id) whose session row is gone. Permanently deleting a session now deletes its
-- schedules first; rows left from before (sessions removed together with their project until 2026-10-30, or a stop
-- between the row delete and the old listener) are removed once here, as the 已安排 list deletes one: its runs go and
-- the schedule is soft-deleted. Only such orphans match, so a rerun changes nothing. Migrations run before the
-- scheduler starts, so no run of these is in flight; a run left mid-step by a crash goes too (its session is gone).
UPDATE `sessions` SET `automation_run_id` = NULL WHERE `automation_run_id` IN (
  SELECT `automation_runs`.`id` FROM `automation_runs` JOIN `automations` ON `automations`.`id` = `automation_runs`.`automation_id`
  WHERE `automations`.`deleted_at` IS NULL AND `automations`.`agent_session_id` IS NOT NULL
    AND `automations`.`agent_session_id` NOT IN (SELECT `id` FROM `sessions`)
);
--> statement-breakpoint
DELETE FROM `automation_runs` WHERE `automation_id` IN (
  SELECT `id` FROM `automations` WHERE `deleted_at` IS NULL AND `agent_session_id` IS NOT NULL
    AND `agent_session_id` NOT IN (SELECT `id` FROM `sessions`)
);
--> statement-breakpoint
UPDATE `automations` SET `deleted_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE `deleted_at` IS NULL AND `agent_session_id` IS NOT NULL AND `agent_session_id` NOT IN (SELECT `id` FROM `sessions`);
