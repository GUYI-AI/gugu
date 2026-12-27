-- What an unsaved text was made against, so a change to the file while the app was closed merges in when it is opened again.
ALTER TABLE `editor_buffers` ADD `base` text;--> statement-breakpoint
ALTER TABLE `editor_buffers` ADD `base_id` text;
