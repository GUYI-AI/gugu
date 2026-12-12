# Programs: other languages, what a program may do, its life

`tools.js` (`apps/agents`) is enough for most tools. Read this when you need another language, an MCP server that exists, a command or a listening port, or when a tool runs long.

## Example

A program in plain Node that runs a command. In `manifest.json`:

```json
{
  "permissions": { "capabilities": ["agents:tools"] },
  "contributes": {
    "mcpServers": [{ "name": "git", "command": "node", "args": ["git.js"] }],
    "instructions": "last_commits() lists the last commits of the folder you work in"
  }
}
```

It speaks MCP over standard input and output, a line for each message. `git.js`:

```js
import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'

const tool = { name: 'last_commits', description: 'The last ten commits here.', inputSchema: { type: 'object', properties: {} } }
const lastCommits = (cwd) => new Promise((done) => {
  execFile('git', ['log', '--oneline', '-10'], { cwd }, (error, out, problem) =>
    done({ content: [{ type: 'text', text: error ? problem || error.message : out }], isError: Boolean(error) }))
})
const answers = {
  initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'git', version: '1.0.0' } }),
  ping: () => ({}),
  'tools/list': () => ({ tools: [tool] }),
  'tools/call': ({ _meta }) => lastCommits(_meta['gugu/workspaceRoot']),
}
createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return // a notification: no answer
  const answer = answers[method] ? { result: await answers[method](params) } : { error: { code: -32601, message: `no ${method}` } }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...answer })}\n`)
})
```

## The command

- `node`: gugu's own runtime. `./x`: a program in your bundle. Anything else is found on PATH: `npx`, `uvx`, `python3`. It is shown as written when the App is installed.
- An argument that names a file of your bundle is given as an absolute path. `env` gives fixed values.
- Every request gets an answer with its `id`, also when it failed: one left out fails all the calls under way. Nothing but MCP goes to standard output.

Who called is in the request's `_meta`, filled in by gugu: `gugu/agent`, `gugu/agentName`, `gugu/agentFace`, `gugu/taskTitle`, `gugu/sessionId`, `gugu/conversation` (its private chat), `gugu/workspaceRoot`, `gugu/model`, `gugu/modelLabel`, `gugu/call`. `apps/agents` says what each is.

A program on `node` has `gugu` too. Its calls are the calling agent's inside this:

<!-- table: calls withCall -->
- `gugu.withCall<T>(meta: Json | undefined, work: () => T): T` (a program only): A program of your own command: runs `work` as the agent of that request (`request.params._meta`).
<!-- /table -->

A `worker_threads` worker has no `gugu`: pass things through the main thread.

## What a program may do

`tools.js`, from API 29: read any file on the computer that the person can, write its data folder, use `gugu.files` with your `files:*`, and reach the hosts in `permissions.network`. No write elsewhere, no subprocess, no listening port, no IP address, no native addon, no WASI, no inspector, no `node:sqlite`, no worker made from a string; a worker of the bundle has the same limits.
It is a limit, not a wall for hostile code.

A command of your own runs as the person does, with all their files: use one only for what needs it, and say so in the App's words.

## Its life

- One process for all sessions, started by the first call and stopped when idle for five minutes. An open file or projection keeps it.
- The working directory is the bundle. Temporary files go to `TMPDIR`, in the data folder. `GUGU_EXTENSION_ID` is your id, `GUGU_EXTENSION_DATA_DIR` the folder of `gugu.readData`, `GUGU_APP_SETTINGS` the settings (`apps/ui/settings`). An upgrade replaces the bundle: write only to the data folder.
- A long call: send MCP progress on its `progressToken` at least every 60 s, or some agents give up after 300 s.
- A cancelled call: MCP cancels that request, a `tools.js` gets `signal`. Release what it held. Other sessions' calls go on.
- Switching the App off, taking `agents:tools` back or uninstalling ends the calls and the process with all it started. An upgrade or a changed setting lets running calls finish; one still starting may be cut.

## Common mistakes

- `console.log` in an MCP program: it breaks the protocol. Use `console.error`.
- State kept in memory. The process stops; write it to the data folder.
- Starting a daemon. It ends with the process, and nobody else can see it.
