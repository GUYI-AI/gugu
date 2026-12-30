# Your App on the person's other computers

Read this when it matters which of their computers something happens on: a message that should arrive where they are, a
service only one computer is signed in to, a file that lives on one disk.

- Your App may not be on a computer yet: `callProgram` there fails until it is. Put it there with `gugu.installOn`
  (`apps/computer`) when the person picks that computer or an agent of it.
- Each computer runs its own programs and keeps its own data folder: what is made there stays there. To read or change it, call your own tool on that computer, `callProgram(tool, args, { device })`
  (`apps/computer`). gugu passes nothing on by itself.
- What they must all agree on, such as which computer receives, goes in `gugu.account`, small values kept in the person's account.

## Example

Notes that are kept on the computer the person chose, whichever computer's agent writes them. In `manifest.json`:

```json
{
  "permissions": { "capabilities": ["agents:tools"] },
  "contributes": {
    "tabs": [{ "name": "main", "title": "Notes", "entry": "main.html" }],
    "mcpServers": [{ "tools": "tools.js" }],
    "instructions": "add_note(text) leaves the person a note on the computer they chose"
  }
}
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<p role="status" id="front"></p>
<button id="here">Receive on this computer</button>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const $ = (selector) => document.querySelector(selector)

$('#here').addEventListener('click', async () => {
  const here = (await gugu.computers()).find((one) => one.thisComputer)
  await gugu.account.set('front', here.id)
})
gugu.account.watch('front', async (front) => {
  const computer = (await gugu.computers()).find((one) => one.id === front)
  $('#front').textContent = computer ? `Notes go to ${computer.name}` : 'Notes go nowhere yet'
})
```

`tools.js`:

```js
async function keep(text) {
  const notes = JSON.parse((await gugu.readData('notes.json')) ?? '[]')
  await gugu.writeData('notes.json', JSON.stringify([...notes, text]))
}

export const add_note = {
  description: 'Leave the person a note on the computer they chose.',
  inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
  async run({ text }) {
    const front = await gugu.account.get('front')
    const computer = (await gugu.computers()).find((one) => one.id === front)
    if (!computer) throw new Error('No computer receives yet: the person opens Notes on one and presses "Receive on this computer".')
    if (computer.thisComputer) await keep(text)
    else {
      if (!computer.online) throw new Error(`${computer.name} is offline: the note was not kept.`)
      const reply = await gugu.callProgram('keep_note', { text }, { device: computer.id })
      if (reply.isError) throw new Error(reply.content[0].text)
    }
    return `Kept on ${computer.name}`
  },
}

export const keep_note = {
  description: 'Keep a note on this computer.',
  inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
  _meta: { ui: { visibility: ['app'] } },
  async run({ text }) {
    await keep(text)
    return 'kept'
  },
}
```

## The calls

<!-- table: calls computers account.get account.set account.watch -->
- `gugu.computers(): { id: string; name: string; thisComputer: boolean; online: boolean; screen: boolean }[]` (not on a phone; API 91): The person's computers, this one first. `id` is what `callProgram`'s `device` takes; `screen: false`: a server with no window.
- `gugu.account.get(key: string)` (not on a phone; API 91): A small value your App keeps in the person's account: the same on all their computers. `null`: none.
- `gugu.account.set(key: string, value: unknown)` (not on a phone; API 91): Keeps a JSON value; `null` removes it. A key is letters, digits, `.`, `_`, `-`, up to 64; a value 4 KB, all of them 16 KB.
- `gugu.account.watch(key: string, handler: (value: unknown) => void): Off` (not on a phone; API 91): The value now, then after each change made on any computer, and again after a reconnect if it moved.
<!-- /table -->

- `computers()` needs no permission and lists no phones. To let the person pick one, use `<gugu-device-picker>` (`apps/computer`), not a list of your own.
- `account` is for small choices: not for data (`apps/data`) nor secrets (`apps/data/credentials`). Only your App reaches its values, and they stay after an uninstall.
- Never ask again on a timer: `watch` tells, in pages and programs alike.
- A program starts when it is first called, and while it watches it is not stopped for being idle. A changed value starts nothing: in a tool, read it with `get`.

## Common mistakes

- A list on one computer expected on another. The data folder is each computer's own.
- A change sent to a computer that is offline and reported as done. Look at `online`, and at what the call answers.
