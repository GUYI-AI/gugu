-- Plan is no longer a permission tier: it is entered with `/plan` and left with its chip, over a tier the session
-- keeps (config.planMode). A session recorded at `plan` becomes Ask (`read-only`), the least it can do, and a Claude
-- chat-panel session, the only one with a plan mode, keeps planning (`planMode`). Rows whose config is not JSON are
-- left alone; their reader reports them. MiMo still offers its native plan tier.
UPDATE `sessions`
SET `config` = json_set(`config`, '$.permissionMode', 'read-only', '$.planMode', json('true'))
WHERE json_valid(`config`) AND json_extract(`config`, '$.permissionMode') = 'plan'
  AND `provider` = 'claude' AND json_extract(`config`, '$.type') = 'acp';
--> statement-breakpoint
UPDATE `sessions`
SET `config` = json_set(`config`, '$.permissionMode', 'read-only')
WHERE json_valid(`config`) AND json_extract(`config`, '$.permissionMode') = 'plan' AND `provider` <> 'mimocode';
