-- Only events attributed to a team member at capture time can leave this device.
ALTER TABLE activity_events ADD COLUMN upload_owner text;
--> statement-breakpoint
ALTER TABLE activity_events ADD COLUMN agent_user_id text;
--> statement-breakpoint
CREATE INDEX activity_events_upload ON activity_events(upload_owner, seq) WHERE upload_owner IS NOT NULL;
