# What agents said

Read this for a page that shows or searches conversations with agents: those gugu runs, and sessions recorded by a command line. It is the person's conversation, with whatever they pasted into it: read it only when your page is about that.

## Example

One agent's whole conversation. In `manifest.json`:

```json
{ "permissions": { "capabilities": ["agents:read:all", "agents:history:all"] } }
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<ol id="said"></ol>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
async function everything(agentId) {
  const found = []
  let before
  do {
    const page = await gugu.readAgentHistory(agentId, before)
    found.unshift(...page.messages) // a page is oldest first, and each next page is older
    before = page.nextCursor
  } while (before !== null) // not `messages.length`: a page where nobody spoke is empty
  return found
}
const { workspace } = await gugu.getContext()
const messages = await everything(workspace.agentId)
document.querySelector('#said').replaceChildren(...messages.map(({ sender, text }) =>
  Object.assign(document.createElement('li'), { textContent: `${sender}: ${text}` })))
```

## An agent of gugu

<!-- table: calls readAgentHistory -->
- `gugu.readAgentHistory(agentId: string, before?: number): ExtensionAgentHistoryPage` (needs `agents:history`; not on a phone): One page of what an agent and its person said, oldest first. A program has it from API 84.
<!-- /table -->

`agents:history` reads the agents your App started, `:all` every one on this computer, `:all-machines` (API 88) also those
on the person's other computers that are on: that computer answers, a page at a time. It does not come with `agents:read`.

A message: `{ messageId, sender, text, turnId, seq, startedAt }`. Only what was said: no thinking, no tool calls. Claude, Codex and OpenCode are read from their own record, closed sessions and terminals too; others only while open. Reading opens nothing.

`not-found`: no such agent, or not yours to see. `unavailable`: not readable now. `invalid`: a `before` that no page gave.
`failed`: it could not be read, as when its computer is off.

## Sessions recorded on a computer

<!-- table: calls sessions.index sessions.read -->
- `gugu.sessions.index(options?: AppSessionIndexOptions): AppSessionIndex` (needs `agents:history:all`): The sessions recorded on a machine: the command line's, and those gugu runs there.
- `gugu.sessions.read(options: AppSessionReadOptions): AppSessionRead` (needs `agents:history:all`): What was said in one; `view: 'context'`: the files it had loaded.
<!-- /table -->

`index({ project?, source?, offset?, limit?, device?, groupPaths? })` → `{ rows, groups, total, pending, stale, nextOffset }`, 100 rows unless you say.

- A row: `{ source, providerSessionId, title, cwd, updatedAt, sizeBytes, filePath, group }`. `source` is `claude-code` or `codex`; their sub-agents are left out. A session of gugu is there once the person's gugu on that computer lists it, archived or not. `group`: `{ key, label, repositoryUrl? }`, as gugu groups tasks by repository or folder: `gugu:task-home` for tasks without one, a `null` `key` when the folder is not known, `repositoryUrl` from the repository's remote.
- `project`: an absolute folder, exactly; a worktree is another. `groupPaths`: folders to group the same way, in `groups`.
- `pending` over 0: still indexing. Call again.

`read({ filePath, source, offset?, limit?, view?, device? })`, a file `index` gave → `{ source, providerSessionId, title, cwd, fileName, turns, total, nextOffset }`, 50 turns unless you say, each `{ role, content, createdAt }`.

`view: 'context'` gives instead what the session had loaded, without the contents: `loaded` (`{ path, kind, scope, chars, truncated, at }`, `kind` `instruction-file`, `rendered-total` or `base-instructions`), `nested` (`{ path, at }`) and `refs`,
the files its tools named. What was not recorded is left out; `at` may be `null`.

Both read the computer of the page's session, or `device`, where the same version of your App is installed and allowed. An answer is up to 1 MB: page.

## Common mistakes

- Stopping at an empty page. Only `nextCursor: null` is the beginning.
- The first page taken for the first words: it is the newest.
