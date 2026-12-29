# Seeing, starting and stopping agents

Read this for a page that shows what the person's agents are doing, or starts them. What they said: `apps/agents/history`. Sending them something: `apps/agents/hand-over`. Letting the person pick one: `<gugu-agent-picker>` there, ❌ a `<select>` of this list.

## Example

Every agent on this computer, and a button to stop one. In `manifest.json`:

```json
{ "permissions": { "capabilities": ["agents:read:all", "agents:control:all"] } }
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<ul class="list" id="agents"></ul>
<p role="alert" id="error"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const fail = (error) => { document.querySelector('#error').textContent = error.message }
async function draw() {
  const agents = await gugu.listAgents()
  document.querySelector('#agents').replaceChildren(...agents.map((agent) => {
    const row = document.createElement('li')
    row.dataset.tone = agent.presentation.tone // gugu's own reading of it: never from status and detail
    const open = Object.assign(document.createElement('button'), { textContent: agent.title })
    open.addEventListener('click', () => gugu.showSession(agent.sessionId, { peek: true }).catch(fail))
    const model = Object.assign(document.createElement('small'), { textContent: agent.modelLabel ?? agent.model ?? '' })
    const stop = Object.assign(document.createElement('button'), { textContent: 'Stop', hidden: agent.presentation.tone !== 'running' })
    stop.addEventListener('click', () => gugu.stopAgent(agent.agentId).catch(fail))
    row.append(open, model, stop)
    return row
  }))
}
gugu.onAgentsChanged(() => draw().catch(fail))
draw().catch(fail)
```

## Which agents

The permission says it, never an argument: `agents:read` the ones your App started, `:all` every one on this computer, `:all-machines` their other computers too. The same for `agents:control`. Declare one of each.

<!-- table: calls listAgents onAgentsChanged stopAgent showSession -->
- `gugu.listAgents(options?: { report?: boolean }): ExtensionAgentView[] | Json` (needs `agents:read`): The agents you may see. `report: true`: `{ agents, devices, unreached, checkedAt }`. A program has it from API 75.
- `gugu.onAgentsChanged(handler: (agentIds: readonly string[]) => void): Off` (needs `agents:read`; not in a program): These agents on this computer changed: list again.
- `gugu.stopAgent(agentId: string)` (needs `agents:control`; not on a phone): Stops one on this computer. What it did stays. A program has it from API 84.
- `gugu.showSession(id: string, options?: { peek?: boolean; orChatWith?: string })` (in a click or key; a page only): Brings a session up, as a click in the task list; `not-found`: not in it. `peek`: beside your page. `orChatWith` (API 66), an agent's id: then its private chat instead.
<!-- /table -->

`onAgentsChanged` tells of this computer, and not of an agent deleted. For others, and for those, list again now and then: with `report: true`, `devices` has each computer (`{ deviceId, label, online, thisMachine, checkedAt }`,
with `:all-machines`), `unreached` the ones that gave no answer, whose agents are not gone (a `null` `deviceId`: no other computer could be asked), and each agent `statusFrom` and `statusAt`. A computer that is off has no agents in the list. Give a `deviceId` to a call as `device:<id>`.

<!-- table: fields ExtensionAgentView -->
- `agentId: string`: `user:<uuid>`, as every call takes an agent.
- `sessionId: string`: For `showSession`.
- `deviceId: string | null`: `null`: this computer.
- `deviceLabel: string | null`: Its name.
- `chatId: string | null`: The chat it was created in; `null`: none.
- `title: string`: The session's name.
- `providerId: string | null`: Its engine: `harness` for a new one like it.
- `model: string | null`: `null`: the engine's default.
- `modelLabel: string | null`: Show `modelLabel ?? model`.
- `transport: 'acp' | 'pty'`: `acp` a chat panel, `pty` a terminal.
- `parentAgentId: string | null`: The one it is listed under.
- `spawnedByThisExtension: boolean`: You started it.
- `status: string | null`: `idle`, `working`, `needs_user`, `error`; `null`: no status.
- `detail: string | null`: Finer: `running`, `parked` (only background work); `approval`, `question`, `plan`, `dialog`; `done`, `plain`.
- `presentation`: The status as gugu draws it: `tone` (`running`, `parked`, `needs_user`, `error`, `done`: finished, not seen yet, `idle`, `none`…) and `label`, the key of its words. Show and count by it.
- `isGenerating: boolean | null`: A turn is under way.
- `lastStopReason: string | null`: How the last turn ended.
- `failure`: Why its engine went away by itself: `{ kind, message, exitCode, signal }`; `null`: fine, or stopped on purpose.
- `lastActionAt: string | null`: Its newest tool call, however long ago.
- `pendingPermissionCount: number | null`: More than 0: it waits for a person.
- `queuedPromptCount: number | null`: Messages waiting to be sent to it.
- `contextTokens: number | null`: What its next turn reads back.
- `rateLimit`: Its account's limit: `{ status: 'allowed' | 'allowed_warning' | 'rejected', resetsAt, window, utilization }`. Back off at a warning.
- `updatedAt: string | null`: When it was last used.
<!-- /table -->

`isGenerating`, the two counts, `contextTokens`, `rateLimit` and `lastActionAt` are `null` for a terminal, an agent not open now, and one on another computer: not known, which is not 0.

## Starting one

`gugu.dispatch(text, { to: { new: true }, spawn })`, with `agents:control`. `spawn`:

- `chat`, required: the group it joins, or `'not_in_any_chat'`. `cwd`: one of that group's folders on that computer, or a folder inside one; its only one needs no word.
- `title`, `harness`, `model`, `transport`: what the person's own new session would have, unless you say. Like one you see: its `providerId` as `harness`, its `model`, its `transport`.
- `device`: `device:<id>`, with `agents:control:all-machines`.

It is yours from then on (`spawnedByThisExtension`), seen also with plain `agents:read`, and stays marked so after your App is uninstalled. On a phone it starts on the page's computer, or the one last online.

Starting an agent and writing to one spend the person's quota, and nothing asks them again. Do it for what they asked, never in a loop.

## What the person is looking at

<!-- table: calls getAppState onAppStateChanged -->
- `gugu.getAppState(): ExtensionAppState`: What gugu's window shows now. A program has it from API 84.
- `gugu.onAppStateChanged(handler: (state: ExtensionAppState) => void): Off` (not in a program): That moved. The same state is not sent twice.
<!-- /table -->
<!-- table: fields ExtensionAppState -->
- `windowFocused: boolean`: gugu's window is in front.
- `activeSessionId: string | null`: The session on screen. Not your `workspace.sessionId`: the person is elsewhere, stop animating and polling.
- `panes`: Each pane: `{ paneId, focused, activeTab: { tabId, kind, agentId?, filePath? } | null }`. The view splits: never assume the first. It says what is open, not what is painted.
<!-- /table -->

`panes` is what is open, not what is seen. Whether your own page is on screen: `getContext().layout.visible`.

`kind` may be any App's: pass over one you do not know. `agentId` needs `agents:read`, `filePath` `files:read`: absent is not given, not that there is none.

Watching with no page open: the background page (`apps/ui/tab`), or your program, which has `listAgents` too. A gugu server without a screen runs background pages only where Chrome is.

## Common mistakes

- "0 waiting" from a `null`.
- A new agent for each item of a list.
