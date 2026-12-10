# The task's browser page

For an App that drives a web page for an agent, and shows the person what it does. gugu lends your program the calling task's own browser page, with the person's logins, and your page shows it. Desktop only, with `agents:tools`.

## Example

A tool that opens an address, and a page that shows it. In `manifest.json`:

```json
{
  "permissions": { "capabilities": ["agents:tools"] },
  "contributes": {
    "tabs": [{ "name": "page", "title": "Page", "entry": "main.html", "perSession": true }],
    "mcpServers": [{ "tools": "tools.js" }],
    "instructions": "open_page(url) opens a page for you and shows it to the person"
  }
}
```

`tools.js`:

```js
const leases = new Map() // session → its page
export const open_page = {
  description: 'Open a web page and answer its title.',
  inputSchema: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } },
  async run({ url }, { session, signal }) {
    const lease = await gugu.pages.acquire({ url })
    leases.set(session, lease)
    lease.onClose(() => leases.delete(session))
    await gugu.showTaskPages() // your perSession tab, beside the task
    signal.throwIfAborted()
    const { result } = await lease.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true })
    return { title: result.value }
  },
}
export const current_page = {
  description: 'The page this task has open.',
  inputSchema: { type: 'object', properties: {} },
  _meta: { ui: { visibility: ['app'] } },
  run: (_args, { session }) => ({ id: leases.get(session)?.id ?? null }),
}
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<button id="pause">Pause</button>
<div id="page" style="height: 80vh"></div>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
let shown = null
async function draw() {
  const { content } = await gugu.callProgram('current_page')
  const { id } = JSON.parse(content[0].text)
  if (id === shown?.id) return
  await shown?.view.close()
  const onError = (error) => gugu.reportError(error.message)
  shown = id && { id, view: await gugu.pages.mount(document.querySelector('#page'), id, { error: onError }) }
}
document.querySelector('#pause').addEventListener('click', () => gugu.taskMessage({ intent: 'pause' }))
gugu.onProgramNotification(({ params }) => { if (params?.tool === 'open_page') draw() })
draw()
```

## The calls

<!-- table: calls pages.acquire pages.mount showTaskPages taskMessage sessionMessage -->
- `gugu.pages.acquire(options?: { url?: string; tab?: string }): GuguPageLease` (needs `agents:tools`; a program only; API 36): The calling task's browser page, opened at `url` when given. `tab` (API 79): that tab of it, a `tab_id` of `session_list_tabs`.
- `gugu.pages.mount(element: HTMLElement, id: string, options?: { error?(error: unknown): void }): { close(): Promise<void> }` (needs `agents:tools`; a computer's page only; API 36): Draws a leased page inside your element; clicks go to the real page.
- `gugu.showTaskPages()` (needs `agents:tools`; a program only; API 36): Opens your `perSession` tabs beside the calling task; answers their tab kinds.
- `gugu.taskMessage(message: { intent: 'pause' | 'continue' })` (needs `agents:tools`; in a click or key; a computer's page only): "Please pause." or "Please continue." to this page's task, in the person's name.
- `gugu.sessionMessage(message: { intent: 'pause' | 'continue' })` (needs `agents:tools`; in a click or key; a computer's page only): The same call.
<!-- /table -->

The page is the calling task's: never name a task, a window or a partition. `url` and `tab` do not go together. On a computer without a desktop all of it is `unavailable`. `showTaskPages` leaves the person's current tab; when to show again is yours to decide. A page that cannot be placed is taken off, and `error` says why.
`taskMessage` sends an ordinary message: it was sent, not obeyed. `failed` may have been sent: do not repeat it. A page an agent works cannot send it.

## The lease

<!-- table: handle GuguPageLease lease -->
- `lease.id: string`: What `pages.mount` takes.
- `lease.title: string`: The page's title when lent.
- `lease.url: string`: Its address when lent.
- `lease.send(method: string, params?: Json, sessionId?: string)`: A browser protocol command, inside a live call of the task.
- `lease.maintain(method: string, params?: Json, sessionId?: string)`: Setting the connection up outside a call: a fixed few commands.
- `lease.onMessage(handler: (method: string, params: Json, sessionId?: string) => void): Off`: Protocol events. They carry no call.
- `lease.onClose(handler: (reason: string) => void): Off`: The lease ended, and why.
- `lease.filePayloads(files: { file: string }[]): SessionAppPageFilePayload[]`: The bytes of chat files an agent handed this call, for a page's file input.
- `lease.presentation(): SessionAppPagePresentation | null`: Where the page is on the screen; `null`: not shown.
- `lease.onPresentation(handler: (value: SessionAppPagePresentation | null) => void): Off`: It moved, zoomed, showed or hid.
- `lease.close(options?: { page?: boolean })`: Releases keys, buttons and control. `page: true` (API 78), in a call: closes the page's tab too.
<!-- /table -->

- `send` needs a call of that task under way. Some of the protocol, and files on the disk (`DOM.setFileInputFiles`), are refused. A cancelled call ends its commands, not the lease. Stopping the task ends the lease.
- `maintain`, for a connection's set-up outside a call: `Page.enable`, `Page.getFrameTree`, `Log.enable`, `Runtime.enable`, `Network.enable`, `Runtime.runIfWaitingForDebugger`, life-cycle events, an empty named world, auto-attach with a flat session, the screen's media, detaching a child.

## A file for the page

A tool parameter (or its items) with `format: 'gugu-file'`, then in the same call:

```js
const [file] = await lease.filePayloads([{ file: card }]) // { name, mimeType, bytes, updatedAt }
await input.setInputFiles({ name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.bytes) }) // Playwright, say
```

Up to 8 files and 25 MiB together; all of them or none. Only the files handed to this call. A file of the disk is put into the chat first: say so in the tool's description.

## Where it is on the screen

For something drawn over the page (`apps/computer/surfaces`): `presentation()` gives `{ space: 'screen-dip', bounds, clip, zoomFactor, relativeTo: { windowId } }`. A point of the page is at `bounds.x + x * zoomFactor`, `bounds.y + y * zoomFactor`. Draw nothing outside `clip`, and nothing at `null`. Ask once, then `onPresentation` tells; also between calls.

## Common mistakes

- An action held back because the page is not shown. Shown or not says nothing about what is allowed.
