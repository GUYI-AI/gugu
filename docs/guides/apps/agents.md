# Tools and skills your App gives agents

With tools, the person's agents use your App as people use its page: read a board, add a card, look something up. You write one JavaScript file; gugu serves it to every session on the
computer the App is on. A program in another language, and what a program may do: `apps/computer/programs`.

More about agents:

<!-- table: pages agents -->
- `apps/agents/binding`: One conversation the person chose for your App
- `apps/agents/follow`: Agents that follow a change
- `apps/agents/hand-over`: Handing something to a person or an agent
- `apps/agents/history`: What agents said
- `apps/agents/notify`: Banners from your App
- `apps/agents/see`: Seeing, starting and stopping agents
<!-- /table -->

## Example

In `manifest.json`:

```json
{
  "permissions": { "capabilities": ["agents:tools"] },
  "contributes": {
    "mcpServers": [{ "tools": "tools.js" }],
    "instructions": "add_card(board, title) puts a card on a .board.json file"
  }
}
```

`tools.js`:

```js
export const add_card = {
  description: 'Add a card to a board.',
  inputSchema: { type: 'object', required: ['board', 'title'], properties: {
    board: { type: 'string', format: 'gugu-file', description: 'The .board.json file' },
    title: { type: 'string' },
  } },
  async run({ board, title }, { agent }) {
    const f = await gugu.files.open({ id: board }) // handed to you: no permission needed
    const id = crypto.randomUUID()
    f.data.cards[id] = { title, by: agent, at: Date.now() }
    return { card: id }
  },
}
```

## In manifest.json

<!-- table: manifest contributes mcpServers skills instructions toolsListed -->
- `mcpServers`: Your programs: `[{ "tools": "tools.js" }]`, or up to 4 of `{ "name", "command", "args"?, "env"? }`.
- `skills`: A folder of `<skill>/SKILL.md`.
- `instructions`: Your one line in every session, up to 160 characters: the tools that matter, and when to read which skill. Required with programs or skills, refused without (a message card may have it).
- `toolsListed`: `true`: ask, at the first install, for your tools to be in every session's own list. The person can switch it.
<!-- /table -->

Both need `agents:tools`.

## A tool

- Every export is one tool, named as it is exported: `description`, `inputSchema` (`type: "object"`) and `run(args, call)`; `annotations` and `_meta` as MCP has them. Anything else exported stops the
  program, naming it: a helper goes in another file of the bundle. `node_modules` is not looked up.
- A string is answered as it is, anything else as JSON. What `run` throws is the agent's error: say what to do.
- Keep an answer under 8 KB, and page the rest: some agents keep no more.
- A step for a person: answer at once saying so. The agent asks them, and calls again.
- `_meta: { ui: { visibility: ['app'] } }`: for your pages only (`apps/computer`). `['model']`: for agents only.

`call`, filled in by gugu, a field it does not know left out:

- `agent` (`user:<uuid>`), `agentName`, `agentFace` (a picture's address), `taskTitle`.
- `session` (for `gugu.showSession`), `workspaceRoot` (its folder, absolute), `model` and `modelLabel` (to show).
- `callId`, this call; `signal`, an `AbortSignal`: the call was cancelled. Stop what is waiting; never do again what may have been done.

`agent` is absent when a page called. Never take an agent's id as an argument: anyone could give another's.

## What an agent hands you

- `"format": "gugu-file"`: a chat's file, by its link or id. gugu checks that the agent can open it, and for this call you open it as that agent, with no permission, also in a chat the person is not in.
- `"format": "gugu-chat"`: a chat, by its id or number; you get the id. For this call you list, make, upload, rename and remove there as the agent, with `files:read` and `files:write`. Name a file by its entry or
  `{ chat, id }`: a bare `{ id }` is `denied`.

`format` counts on a tool's own parameters and on the items of a list of strings, not inside an object.

What `run` does through `gugu` is the calling agent's: its name on the change, its membership that decides. Any other chat or file is `denied`. After `run` ended, a timer it set is
`denied` too: `await` all of it. What no call started (`files.onChanged`, a timer set at the start) is the person's, by your permissions. It holds when two agents' calls work on one file at once. A file opened for an agent closes when its last call ends.

In a tool `gugu` has no presence and nothing that needs a click. To change a file:

- JSON: `f.data`; or, as agents write, `f.edit(old, next)` on `f.text`, the file indented by two (`apps/data/live`).
- A new file: `gugu.files.upload(place, file)` or `gugu.files.create(…)`, with `sourceMessageIds` when messages asked for it.
- New content: `gugu.files.replace(entry, blob, { expectedUpdatedAt: entry.updatedAt })`. With `entry.readOnly`: `gugu.files.copy`.

## Skills

`skills` is a folder of `<skill>/SKILL.md`: how to do a whole job with your tools. Its description says when to read it. Sessions that start with the App on have them from the start, the others
in `catalog_list`. Longer behaviour belongs there, not in `instructions`.

## How agents find them

In every session at once, in `catalog_list`, as `<App id>__<tool>`. With `toolsListed` and the person's yes, also in each new session's own list. They are for the agents of whoever installed the App: others in the chat install it
for theirs. The person can switch `agents:tools` off; calls are then refused.

## Common mistakes

- A default export, or a constant exported for a test: the program does not start.
- Ids of agents kept in the bundle. Who calls is `agent`.
- A tool for each button. Give agents the few that do the job.
