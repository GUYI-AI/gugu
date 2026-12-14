-- A selected Codex subscription belongs to Settings, not a session's model, draft, or schedule.
-- Rewrite only the exact old option shape in known Codex model fields; preserve billing records and prompt text.
CREATE TEMP TABLE codex_subscription_model_ids (
  source TEXT NOT NULL,
  row_id TEXT NOT NULL,
  model TEXT NOT NULL,
  PRIMARY KEY (source, row_id)
) WITHOUT ROWID;
--> statement-breakpoint
WITH stored(source, row_id, option_id) AS (
  SELECT 'session', id, json_extract(config, '$.model') FROM sessions WHERE provider = 'codex' AND json_valid(config)
  UNION ALL
  SELECT 'context', id, json_extract(config, '$.contextChoice.model') FROM sessions WHERE provider = 'codex' AND json_valid(config)
  UNION ALL
  SELECT 'memory', key, json_extract(value, '$.lastStarted.model') FROM app_settings
    WHERE key = 'newSessionMemory' AND json_valid(value) AND json_extract(value, '$.lastStarted.provider') = 'codex'
  UNION ALL
  SELECT 'threshold', entry.key, json_extract(entry.key, '$[1]')
    FROM app_settings AS settings
    JOIN json_each(CASE WHEN json_valid(settings.value) THEN settings.value END) AS entry
    WHERE settings.key = 'contextThresholds'
      AND CASE WHEN json_valid(entry.key) THEN json_extract(entry.key, '$[0]') END = 'codex'
  UNION ALL
  SELECT 'schedule', id, json_extract(agent_config, '$.model') FROM automations
    WHERE json_valid(agent_config) AND json_extract(agent_config, '$.provider') = 'codex'
), legacy(source, row_id, account, model) AS (
  SELECT source, row_id,
    substr(substr(option_id, 14), 1, instr(substr(option_id, 14), ':') - 1),
    substr(option_id, 14 + instr(substr(option_id, 14), ':'))
  FROM stored WHERE option_id GLOB 'subscription:*:*'
)
INSERT INTO codex_subscription_model_ids
SELECT source, row_id, model FROM legacy
WHERE account <> '' AND account NOT GLOB '*[^A-Za-z0-9_-]*' AND model <> ''
  AND model NOT GLOB 'platform:*' AND model NOT GLOB 'custom:*' AND model NOT GLOB 'subscription:*';
--> statement-breakpoint
UPDATE sessions SET config = json_set(config, '$.model', legacy.model)
FROM codex_subscription_model_ids AS legacy WHERE legacy.source = 'session' AND sessions.id = legacy.row_id;
--> statement-breakpoint
UPDATE sessions SET config = json_set(config, '$.contextChoice.model', legacy.model)
FROM codex_subscription_model_ids AS legacy WHERE legacy.source = 'context' AND sessions.id = legacy.row_id;
--> statement-breakpoint
UPDATE app_settings SET value = json_set(value, '$.lastStarted.model', legacy.model)
FROM codex_subscription_model_ids AS legacy WHERE legacy.source = 'memory' AND app_settings.key = legacy.row_id;
--> statement-breakpoint
UPDATE automations SET agent_config = json_set(agent_config, '$.model', legacy.model)
FROM codex_subscription_model_ids AS legacy WHERE legacy.source = 'schedule' AND automations.id = legacy.row_id;
--> statement-breakpoint
-- Prefer an existing plain key; otherwise keep the first legacy key in stable order.
WITH threshold_keys AS (
  SELECT entry.key AS old_key, app_settings.value -> entry.fullkey AS preference,
    CASE WHEN legacy.model IS NULL THEN entry.key ELSE json_array('codex', legacy.model) END AS model_key
  FROM app_settings JOIN json_each(CASE WHEN json_valid(app_settings.value) THEN app_settings.value END) AS entry
  LEFT JOIN codex_subscription_model_ids AS legacy ON legacy.source = 'threshold' AND legacy.row_id = entry.key
  WHERE app_settings.key = 'contextThresholds'
), ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY model_key ORDER BY old_key <> model_key, old_key) AS n FROM threshold_keys)
UPDATE app_settings SET value = (SELECT json_group_object(model_key, json(preference)) FROM ranked WHERE n = 1)
WHERE key = 'contextThresholds' AND EXISTS (SELECT 1 FROM codex_subscription_model_ids WHERE source = 'threshold');
--> statement-breakpoint
DROP TABLE codex_subscription_model_ids;
