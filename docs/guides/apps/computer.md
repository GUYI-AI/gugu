# The person's computers: pick one, call your program there

Read this for a page that needs something a page cannot do, such as reading a disk, listing processes or running a command, on this computer or another of the person's. The program is a tool of yours (`apps/agents`).

More about computers:

<!-- table: pages computer -->
- `apps/computer/browser-page`: The task's browser page
- `apps/computer/everywhere`: Your App on the person's other computers
- `apps/computer/programs`: Programs: other languages, what a program may do, its life
- `apps/computer/screen`: A picture of something, and input into it
- `apps/computer/surfaces`: A small window floating on the screen
<!-- /table -->

## Example

The free space of the picked computer. In `manifest.json`:

```json
{
  "permissions": { "capabilities": ["agents:tools"] },
  "contributes": {
    "tabs": [{ "name": "main", "title": "Disk", "entry": "main.html" }],
    "mcpServers": [{ "name": "disk", "command": "node", "args": ["disk.js"] }],
    "instructions": "disk_free() tells a computer's free space"
  }
}
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<gugu-device-picker id="where"></gugu-device-picker>
<h2 id="free"></h2>
<p role="alert" id="error"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const $ = (selector) => document.querySelector(selector)
const why = {
  'not-installed': 'Install this App on that computer first.', 'version-mismatch': 'That computer has another version of this App.',
  unavailable: 'That computer does not answer.',
}
async function draw() {
  $('#error').textContent = ''
  const { device } = await gugu.getContext() // absent: this computer
  try {
    const { isError, content, structuredContent } = await gugu.callProgram('disk_free', {}, { device: device?.id })
    if (isError) throw new Error(content[0].text)
    $('#free').textContent = `${Math.round(structuredContent.free / 1e9)} GB free`
  } catch (error) {
    $('#free').textContent = ''
    $('#error').textContent = why[error.code] ?? error.message
  }
}
$('#where').addEventListener('change', draw)
draw()
```

`disk.js` is an MCP program: `apps/computer/programs`.

## The picker

`<gugu-device-picker>` (`apps/ui/components`) lists the person's computers and remembers the pick for your App until gugu restarts. It needs no permission, and the context says only the one picked: `getContext().device`, `{ id, name, online }`. It is hidden on a phone.
A list where each row has its own computer: `<gugu-device-picker own>` in each row (API 89). Save `value` with the row, set it back when you draw, and pass it as that row's `device`; `getContext().device` is untouched.
Never draw your own list for the person to pick from; what your App does by itself on their computers: `apps/computer/everywhere`. An agent started there: `spawn.device` (`apps/agents/see`).

## The call

<!-- table: calls callProgram -->
- `gugu.callProgram(tool: string, args?: Json, options?: { server?: string; device?: string }): { content: unknown[]; structuredContent?: Json; isError?: boolean }`: A tool of your own program. `device`: on that computer; `server`: one of several programs. A program has it from API 84; its call without `device` is its own program on this computer.
<!-- /table -->

- It needs `agents:tools`, on that computer too, with the same version of your App installed.
- The answer is the tool's: a `tools.js` answers text in `content[0].text`; another program may add `structuredContent`. A tool that failed answers `isError: true`; the call itself does not throw.
- Without `device`, the tab of a session on another computer calls the program there; a phone's calls the session's computer, and elsewhere a phone needs `device`.
- `server` picks one of several programs, by name.
- A tool with `_meta.ui.visibility` `['model']` is for agents: a page is refused.
- The program learns that a page called (`"gugu/caller": "app"`), the tab's session and folder, and the agent when one works the page.
- Another computer: 1 MB each way (`too-large`); no answer in 75 s is `unavailable`, and it may have run.

## Your App on another of their computers

Your App is on the computers it was installed on, so `callProgram` elsewhere fails until you put it there. Do it when the person makes that computer matter, such as picking an agent of it in `<gugu-agent-picker>`:

```js
$('#helper').addEventListener('change', async () => {
  try {
    await gugu.installOn({ agent: $('#helper').value })
  } catch (error) {
    $('#note').textContent = error.message
  }
})
```

<!-- table: calls installOn -->
- `gugu.installOn(target: { agent: string } | { device: string }): { installed: boolean }` (a computer's page only; API 91): Puts your App on another of the person's computers, the one of `agent` (`user:<uuid>`) or `device` (`device:<id>`), as a first install there gives it (what they took back or narrowed here does not go with it); nothing is asked. Resolves once it is there; `installed: false`: it had this or a newer version.
<!-- /table -->

- Nothing is asked: they agreed to your App here. It takes some seconds: say so while you wait.
- A computer that does not answer is an error; call again at the next pick. Only a page the person works may call it, not on a phone.
- It is installed there as on any computer: a first time, with what your manifest declares, for every agent there. What they took back or narrowed here does not go with it, nor do later changes; a later call brings an older version up to yours.

## Scripts the person approves

For a machine with neither gugu nor your App on it: a bash script, run on this computer or over SSH. It needs `scripts:run:all-machines`.

<!-- table: calls approveScripts runScript -->
- `gugu.approveScripts(scripts: { name: string; script: string }[]): { approved: boolean }` (needs `scripts:run:all-machines`; in a click or key; a computer's page only; API 82): Asks the person to let you run these scripts, in gugu's sheet with each one's text.
- `gugu.runScript(script: string, options?: { on?: string }): { code: number | null; stdout: string; stderr: string; ended: 'exit' | 'timeout' | 'too-much-output' }` (needs `scripts:run:all-machines`; a computer's page only; API 82): Runs a script they approved with `bash -s`. `on`: a `device:<id>` or `ssh:<name>`; absent: this computer.
<!-- /table -->

- A script runs only after the person said yes to its exact text in gugu's sheet. One changed character is another script: ask again. One ask takes up to 16 scripts of 64 KiB each.
- `on`: `getContext().device.id` for a computer of theirs that this one reaches over SSH or a tunnel, or `ssh:<name>` for a name in their ssh config. Any other computer is `unavailable`. Never write a host, a key or `ssh` in the script.
- The answer is `{ code, stdout, stderr, ended }`. `ended` is `timeout` after 20 s and `too-much-output` past 4 MB: on this computer the script and what it started were stopped; over SSH only the connection was cut, and the script may run on there until it ends. A machine that cannot be reached answers what ssh said in `stderr`, with `code` 255.
- A computer’s page only. The target needs Bash. On local Windows, install Git for Windows. Gugu uses Git Bash and reports `unavailable` if it cannot find it. WSL does not count.

## Common mistakes

- A failed tool drawn as an empty list. Look at `isError`.
- The same write sent again after `unavailable`. Read first what happened.
