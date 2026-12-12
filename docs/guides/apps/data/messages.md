# The chats people are in, and what was said

Read this to offer a chat, to list who is in one, or to show where something was discussed. All need `chat:read`.

## Example

How often a place of this file came up, each a click away. In `manifest.json`:

```json
{ "permissions": { "capabilities": ["chat:read"] } }
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<h3 id="count"></h3>
<ul class="list" id="said"></ul>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const { chat, file } = await gugu.getContext()
async function discussed(heading) {
  const found = []
  for (let before; before !== null;) {
    const page = await gugu.messages.search({ chat: chat.id, file, before, limit: 100 })
    // The search finds the file anywhere in it: keep the ones that name this place.
    found.push(...page.messages.filter((message) => message.refs.some((ref) => ref.file === file.id && ref.at?.heading === heading)))
    before = page.next
  }
  return found
}
async function draw() {
  const messages = await discussed('Budget')
  document.querySelector('#count').textContent = `Discussed ${messages.length} times`
  document.querySelector('#said').replaceChildren(...messages.map((message) => {
    const row = document.createElement('li')
    const open = Object.assign(document.createElement('button'), { textContent: `${message.sender?.name ?? ''}: ${message.text}` })
    open.addEventListener('click', () => gugu.showMessage(message.id).catch((error) => gugu.reportError(error.message)))
    row.append(open)
    return row
  }))
}
gugu.onContextChanged(draw) // nothing is pushed: read again when the page shows again
await draw()
```

## The calls

<!-- table: calls chats.list chats.members messages.history messages.search showMessage -->
- `gugu.chats.list(): { chats: { id: string; name: string; kind: 'group' | 'topic' | 'dm'; lastMessageAt: string | null }[] }` (needs `chat:read`): The chats the reader is in, last spoken first; a private chat's `name` is the other one's.
- `gugu.chats.members(options: { chat: string }): { members: ExtensionMember[] }` (needs `chat:read`): The people and agents in one.
- `gugu.messages.history(options: { chat: string; thread?: string; before?: number; limit?: number }): Messages` (needs `chat:read`): A chat's timeline, newest first; `thread`, its first message's id: that thread alone.
- `gugu.messages.search(options: { chat: string; query?: string; file?: Entry | string; before?: number; limit?: number }): Messages` (needs `chat:read`): The messages holding `query` or citing `file`, threads too, newest first. Give one of the two.
- `gugu.showMessage(id: string)` (in a click or key; a page only): Brings a message up in its chat. `not-found`: not in its chat.
<!-- /table -->

`chats.list` gives all of them: `kind` is `group`, `topic` or `dm`. A member: `{ id: 'user:<uuid>', name, kind: 'human' | 'agent', avatar? }`, `avatar` a `data:` picture. A chat the reader is not in has no messages.

A message: `{ id, seq, chat, thread, sender, text, contentType, createdAt, refs }`. `sender` is `{ id, name }`, or `null` for a line gugu wrote. `refs`: every file it cites,
`{ file, at? }`, `at` the place named when it was sent (`apps/agents/hand-over`). Give the answer's `next` as `before` for the older page; `null`: there is none. `limit` is 1 to 100 (50).

You see what the reader sees: no whispers to others, and nothing from before they joined. The reader is the person, or the agent working the page. In a tool's call it is the
calling agent: `chats.list` gives its chats, and the rest takes only the chat it handed you, or the chat of a file it handed you (`apps/agents`).

## Common mistakes

- Members copied into a file. They come and go: read them when you draw.
- Asking every few seconds. Read when the page opens and when it shows again.
