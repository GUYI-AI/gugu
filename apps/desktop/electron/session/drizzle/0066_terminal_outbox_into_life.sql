-- Terminal sessions move into session-life (③), as ACP did in 0044: a terminal session's queued messages, still in its
-- config's legacy outbox from the version before, become its session_pending rows in the old array's order. A row
-- that was being dispatched stays dispatching; Life's boot claim turns it unknown (never replayed). A receipt already
-- written on the message row wins over the outbox. The provider list follows LIFE_PTY_PROVIDERS (session-pending.ts).
INSERT OR IGNORE INTO `messages` (`id`,`session_id`,`content`,`sender`,`metadata`)
SELECT json_extract(j.value,'$.id'), s.id, json_extract(j.value,'$.text'), 'user',
  json_object('kind',CASE WHEN json_extract(j.value,'$.kind')='session-direct' THEN 'session-direct' ELSE 'ordinary-message' END)
FROM `sessions` s, json_each(CASE WHEN json_valid(s.config) THEN s.config ELSE '{}' END,'$.messageOutbox') j
WHERE s.runtime = 'pty' AND s.provider IN ('claude', 'codex')
  AND (json_extract(j.value,'$.kind') IS NULL OR json_extract(j.value,'$.kind') IN ('ordinary','session-direct'))
ORDER BY s.rowid, CAST(j.key AS integer);
--> statement-breakpoint
INSERT OR IGNORE INTO `session_pending` (`session_id`,`message_id`,`kind`,`state`)
SELECT s.id, json_extract(j.value,'$.id'),
  CASE WHEN json_extract(j.value,'$.kind')='session-direct' THEN 'session-direct' ELSE 'ordinary' END,
  CASE WHEN json_extract(j.value,'$.state')='dispatching' THEN 'dispatching' ELSE 'queued' END
FROM `sessions` s, json_each(CASE WHEN json_valid(s.config) THEN s.config ELSE '{}' END,'$.messageOutbox') j
WHERE s.runtime = 'pty' AND s.provider IN ('claude', 'codex')
  AND (json_extract(j.value,'$.kind') IS NULL OR json_extract(j.value,'$.kind') IN ('ordinary','session-direct'))
ORDER BY s.rowid, CAST(j.key AS integer);
--> statement-breakpoint
INSERT OR IGNORE INTO `session_pending` (`session_id`,`message_id`,`kind`,`state`,`native_receipt_id`)
SELECT session_id,id,CASE WHEN json_extract(metadata,'$.kind')='session-direct' THEN 'session-direct' ELSE 'ordinary' END,
  CASE WHEN json_extract(metadata,'$.state')='outcome-unknown' THEN 'unknown' ELSE json_extract(metadata,'$.state') END,
  json_extract(metadata,'$.nativeReceiptId')
FROM `messages`
WHERE session_id IN (SELECT id FROM `sessions` WHERE runtime = 'pty' AND provider IN ('claude', 'codex'))
  AND json_valid(metadata) AND json_extract(metadata,'$.kind') IN ('ordinary-message','session-direct')
  AND json_extract(metadata,'$.state') IN ('queued','dispatching','accepted','failed','outcome-unknown');
--> statement-breakpoint
UPDATE `session_pending` SET
  state = (SELECT CASE WHEN json_extract(m.metadata,'$.state')='outcome-unknown' THEN 'unknown' ELSE json_extract(m.metadata,'$.state') END FROM messages m WHERE m.id=message_id),
  native_receipt_id = (SELECT json_extract(m.metadata,'$.nativeReceiptId') FROM messages m WHERE m.id=message_id)
WHERE session_id IN (SELECT id FROM `sessions` WHERE runtime = 'pty' AND provider IN ('claude', 'codex'))
  AND message_id IN (SELECT id FROM messages WHERE json_valid(metadata) AND json_extract(metadata,'$.state') IN ('queued','dispatching','accepted','failed','outcome-unknown'));
--> statement-breakpoint
UPDATE `sessions` SET config=json_remove(config,'$.messageOutbox','$.spawnStartupState')
WHERE runtime = 'pty' AND provider IN ('claude', 'codex') AND json_valid(config);
--> statement-breakpoint
UPDATE `messages` SET metadata=json_remove(metadata,'$.state','$.nativeReceiptId')
WHERE json_valid(metadata) AND id IN (SELECT message_id FROM session_pending WHERE session_id IN
  (SELECT id FROM `sessions` WHERE runtime = 'pty' AND provider IN ('claude', 'codex')));
