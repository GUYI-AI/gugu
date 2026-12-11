# One conversation the person chose for your App

For an App built around one conversation, as a home page for someone's assistant: its unread mark, its files, a draft into it, its agent's schedules, or your page beside it. The person chooses which in the App's permissions. You get no id, no
messages and no people of it. Desktop only: an App for phones may not ask for it.

## Example

Shows a file the assistant keeps, and starts a message to it. In `manifest.json`:

```json
{
  "platforms": ["desktop"],
  "permissions": {
    "capabilities": ["chat:unread", "chat:files", "chat:draft"],
    "bindings": [{ "name": "main", "kind": "conversation", "actions": ["unread", "files", "draft"] }]
  },
  "contributes": { "tabs": [{ "name": "main", "title": "Today", "entry": "main.html" }], "unreadSource": { "binding": "main" } }
}
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<ul class="list" id="today"></ul>
<p role="status" id="note"></p>
<button class="primary" id="ask">Plan my day</button>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const note = document.querySelector('#note')
const why = {
  unbound: 'Choose a conversation in this App\'s permissions.', missing: 'Nothing planned yet.',
  unprepared: 'Not ready yet.', unavailable: 'Cannot be read now.',
}
const today = await gugu.bindings.read('main', 'today.json')
if (today.state !== 'ready') note.textContent = why[today.state]
else {
  document.querySelector('#today').replaceChildren(...JSON.parse(today.content).map((item) =>
    Object.assign(document.createElement('li'), { textContent: item })))
}
document.querySelector('#ask').addEventListener('click', () => {
  gugu.dispatch('Plan my day.', { draft: true, to: { binding: 'main' } }).catch((error) => { note.textContent = error.message })
})
```

## In manifest.json

<!-- table: manifest permissions bindings -->
- `bindings`: One conversation the person chooses for you: `[{ "name", "kind": "conversation", "actions" }]`.
<!-- /table -->
<!-- table: manifest contributes unreadSource conversationSurface -->
- `unreadSource`: `{ "binding" }`: that conversation's unread shows as a red dot on your App.
- `conversationSurface`: `{ "binding", "placement": "side-panel" }`: your main page is the panel beside that conversation. API 41.
<!-- /table -->

Each action has its permission, agreed to and taken back on its own: `unread` `chat:unread` (always), `files` `chat:files`, `draft` `chat:draft`, `surface` `chat:surface`, `schedules` `chat:schedules`, `schedules:control` `chat:schedules:control`.
The red dot follows the conversation also before your page was ever opened; opening the page marks nothing read. Your own tab's badge is apart from it. A topic cannot be chosen.

## Its files

<!-- table: calls bindings.get bindings.list bindings.read -->
- `gugu.bindings.get(name: string): AppUnreadBinding` (needs `chat:unread`; a page only; API 37): `bound` with an opaque `handle`, or `unbound`; `actions` are the granted ones.
- `gugu.bindings.list(name: string, options?: { folder?: string }): AppBoundList` (needs `chat:files`; a page only; API 40): One folder of its files by path (`''` the top; none: all).
- `gugu.bindings.read(name: string, path: string): AppBoundRead` (needs `chat:files`; a page only; API 40): One file's text by path, up to 20 MiB.
<!-- /table -->

Read only, by path from the top (no `..`, no id). An entry: `{ name, path, type, contentType, size, createdAt, updatedAt }`. Every answer has a `state`: `ready`, or why not, as above; never an empty list instead.

A draft is `gugu.dispatch` (`apps/agents/hand-over`). `attach: [{ file: path }]`, up to 9, puts files that `list` gave you into it (API 50).

## Your page beside it

With `conversationSurface`, gugu draws the conversation itself and your main page as the panel on its right.

<!-- table: calls bindings.surface bindings.setPanel bindings.onSurface -->
- `gugu.bindings.surface(name: string): AppBindingSurface` (needs `chat:surface`; a page only; API 41): Whether it is drawn beside this page, and your panel's state.
- `gugu.bindings.setPanel(name: string, options: { collapsed: boolean }): AppBindingSurface` (needs `chat:surface`; a page only; API 41): Collapses or expands your panel.
- `gugu.bindings.onSurface(handler: (surface: AppBindingSurface) => void): Off` (needs `chat:surface`; a page only; API 41): What `surface` answers, each time it changes.
<!-- /table -->

`{ state: 'bound', panel: { collapsed, inset } }`, or `{ state: 'unbound' }` when your page is elsewhere. gugu's button covers the panel's top right corner: make your top row `inset.top` px high, and keep `inset.right` px free.

## Its agent's schedules

When it is the person's private chat with an agent of theirs, on this computer:

<!-- table: calls bindings.schedules bindings.controlSchedule bindings.onSchedulesChanged -->
- `gugu.bindings.schedules(name: string): AppBoundSchedules` (needs `chat:schedules`; a page only; API 43): That agent's schedules.
- `gugu.bindings.controlSchedule(name: string, change: { operationId: string; op: 'register' | 'update' | 'pause' | 'resume' | 'remove'; scheduleId?: string; revision?: string; title?: string; prompt?: string; at?: string; cron?: string; tz?: string }): AppScheduleReceipt` (needs `chat:schedules:control`; a page only; API 43): Makes or changes one.
- `gugu.bindings.onSchedulesChanged(name: string, handler: (change: { name: string }) => void): Off` (needs `chat:schedules`; a page only; API 43): They changed: list again.
<!-- /table -->

`schedules` answers `{ state: 'ready', schedules }`, or `unbound`, `elsewhere` (the agent lives on another computer), `unavailable`. Each:

<!-- table: fields AppBoundSchedule -->
- `id: string`: `schedule:<id>`.
- `revision: string`: Changes whenever it does.
- `title: string`: Its name.
- `prompt: string`: What the agent is told when due; only the agent changes it.
- `at: string | null`: Once.
- `cron: string | null`: Or again and again.
- `tz: string | null`: The zone of both.
- `state: 'active' | 'paused' | 'ended'`: `ended`: its one time has passed.
- `nextRunAt: string | null`: ISO time.
- `lastRun`: `{ status, at }`.
- `updatedAt: string`: ISO time.
<!-- /table -->

`controlSchedule`: `register` takes `prompt`, and `at` or `cron`; `update` a `title` or a new time, never the prompt; `update`, `pause`, `resume` and `remove` take `scheduleId` and the `revision` you read. The answer's `status`: `applied`, `conflict` (it changed: list again, decide, with a
new `operationId`) or `missing`. The same `operationId` again changes nothing more. A run under way goes on, and `remove` is `unavailable` meanwhile. Closing the page or uninstalling the App leaves the schedules.

## Common mistakes

- An empty page for `unbound`. Say where to choose.
