-- A session belongs to one Gugu account (owner direction 12-14: personal and team are isolated identities; the
-- computer follows the sign-in, the sessions stay with their own identity). Rows from before are filled at start by
-- session-owner.ts from the agent roster, which records each agent's owner.
ALTER TABLE `sessions` ADD `owner_user_id` text;