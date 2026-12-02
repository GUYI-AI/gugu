-- A local projects row's view state was keyed `project:<local id>`, the spelling that outward means a project group's chat
-- id (project-public-id.ts). It is the row's own state (one per root folder on this computer), so it moves to
-- `projectRoot:<local id>`; nothing else in view state starts with `project:`.
UPDATE OR REPLACE `kv` SET `key` = 'view-state:projectRoot:' || substr(`key`, length('view-state:project:') + 1)
WHERE `key` LIKE 'view-state:project:%';
