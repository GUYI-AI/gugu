# gugu.bindings — the agent behind the chosen conversation

The binding of `apps-bindings` (`chat:unread`, the one conversation the person chooses), when that conversation is the
person's private one with an agent of theirs: more actions on it, each with its own capability,
consented and withdrawn on its own; `get` lists the granted ones in `actions`.
API 43, when that conversation is the person's private one with an agent of theirs: `"schedules"` (with `chat:schedules`)
and `"schedules:control"` (with `chat:schedules:control`; needs `"schedules"` too) — that agent's schedules, the ones its
own `schedule_*` tools and the person's list show, on this computer. Another
chat, or someone else's agent: `denied`.
- `gugu.bindings.schedules("main")` → `{ state: "ready", schedules }`, each `{ id, revision, title, prompt, at, cron, tz,
  state: "active" | "paused" | "ended", nextRunAt, lastRun: { status, at } | null, updatedAt }`; or `unbound`,
  `elsewhere` (the agent lives on another computer) or `unavailable` (try again later).
- `gugu.bindings.onSchedulesChanged("main", fn)` → unsubscribe: they changed, list again. Silent for good once the grant goes.
- `gugu.bindings.controlSchedule("main", { operationId, op, … })`, `op`: `register` (`prompt`, `title?`, `at` or `cron`,
  `tz?`), `update` (`title` and/or a new time; what it asks stays the agent's), `pause`, `resume`, `remove` — those four
  with `scheduleId` and the `revision` you read. → `{ operationId, op, status, scheduleId, revision, at }`: `applied`,
  `conflict` (changed since: list, decide, new `operationId`) or `missing`. The same `operationId` again answers the same
  receipt, never a second change. A run under way is never stopped (`remove` then: `unavailable`). Closing your page,
  disabling or uninstalling your App leaves the schedules as they are.
