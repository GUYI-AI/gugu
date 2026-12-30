# gugu's components: icons, people, times, files, empty states, pickers

Use these for what plain HTML cannot draw: an icon, a person's face, a time, a file, an empty page, a choice of computer or of agent.
They are on every App page; import nothing. Plain HTML is enough for everything else (`apps/ui`).

## Example

The files an App's program made, on the computer the person picks. `main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<div class="row">
  <gugu-device-picker id="where"></gugu-device-picker>
  <button id="refresh" aria-label="Refresh"><gugu-icon name="refresh"></gugu-icon></button>
</div>
<ul class="list" id="files"></ul>
<gugu-empty id="none" icon="archive" hidden><strong>No exports yet</strong><small>What your agents export shows here</small></gugu-empty>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const $ = (selector) => document.querySelector(selector)
const element = (tag, attributes) => {
  const made = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value)
  return made
}

async function draw() {
  const { device } = await gugu.getContext() // the picked computer; absent: this one
  const { structuredContent } = await gugu.callProgram('list_exports', {}, { device: device?.id })
  const files = structuredContent.files // [{ name, by: 'user:…', at: '2026-12-10T08:30:00Z' }]
  $('#files').replaceChildren(...files.map((file) => {
    const row = document.createElement('li')
    const name = document.createElement('strong')
    name.textContent = file.name
    const text = document.createElement('div')
    text.append(name, element('gugu-avatar', { user: file.by, name: '', size: 'xs' }))
    row.append(element('gugu-file-mark', { name: file.name }), text, element('gugu-time', { datetime: file.at }))
    return row
  }))
  $('#none').hidden = files.length > 0
}
const show = () => draw().catch((error) => gugu.reportError(error.message))
$('#refresh').addEventListener('click', show)
$('#where').addEventListener('change', show)
show()
```

`list_exports` is this App's own program: `apps/computer`. The faces need `chat:read`.

## The components

<!-- table: elements -->
- `<gugu-icon>`: one of gugu's icons, in the text's colour.
  - `name`: the icon, as lucide names it: `bell`, `users`, `search`, `settings`, `plus`, `x`, `check`, `pin`, `trash-2`, `chevron-right`, `refresh`, `ellipsis`…
  - `size`: `md` or `lg`; none: small
  - `label`: what it says, when it stands alone outside a button
  - `customElements.get('gugu-icon').names`: every name
- `<gugu-avatar>`: the face of someone in this chat, person or agent (needs `chat:read`).
  - `user`: `user:<uuid>`
  - `name`: present: their name beside the face
  - `label`: the name of someone who is not in this chat
  - `size`: `xs`, `sm` (the default), `md` or `lg`
- `<gugu-time>`: a time as people say it (3 min ago, 08:20, Yesterday), in the reader's language, kept current.
  - `datetime`: ISO 8601, or milliseconds
- `<gugu-empty>`: an empty page or list: put a `<strong>`, a `<small>` and, when there is something to do, a `button.primary` in it.
  - `icon`: a `<gugu-icon>` name
- `<gugu-file-mark>` (API 56): a file's icon in its colour.
  - `name`: the file's name; its suffix picks the icon
  - `mime`: its content type, for a name without a suffix
  - `tile`: present: on a tile, as gugu's file cards draw it
  - `folder` (API 63): present: a folder
  - `open` (API 63): with `folder`: an open one
- `<gugu-device-picker>` (API 81): a button that opens gugu's list of the person's computers and keeps the pick for your App until it restarts; with `own`, for that element alone; hidden on a phone; needs no permission. What the pick is for: `apps/computer`.
  - `own` (API 89): present: it holds its own pick, one a row of a list; save its `value` with the row
  - `value` (API 89): with `own`: `device:<id>`, the computer it shows; absent: this one
  - `value`: `device:<id>` of the picked computer; `undefined`: this one. With `own`, settable
  - `device`: with `own`: `{ id, name, online, thisComputer }` of what it shows (this one's `id` too), or `null`
  - the `change` event: another computer was picked
- `<gugu-agent-picker>` (API 87): a button showing one of the person's agents (face, name, computer, offline); a press opens gugu's sheet of all their agents by computer. The way to let them pick an agent: ❌ a list or `<select>` of your own. Drawing `value` needs `agents:read:all-machines`.
  - `value`: `user:<uuid>`: the agent it shows; absent: none yet
  - `value`: the same, readable and settable
  - `agent`: `{ agentId, name, computer, thisComputer, online }` of what it shows, or `null`
  - the `change` event: the person picked another agent
- `<gugu-member-picker>` (API 89): a button showing one person or agent of a chat (face, name); a press opens gugu's sheet of its members. The way to let them pick a member: ❌ a list or `<select>` of your own. Needs `chat:read`.
  - `value`: `user:<uuid>`: the member it shows; absent: none yet
  - `chat`: the chat whose members, by id (`chats.list`); absent: the page's own
  - `value`: the same, readable and settable
  - `member`: `{ id, name, kind }` of what it shows, or `null`
  - the `change` event: the person picked another member
<!-- /table -->

Size and place them with your own CSS, as any element.

## Common mistakes

- A wrong icon name draws nothing: the page reports a hint that names the close ones.
- `<gugu-avatar user>` without `chat:read` in the manifest, or for someone not in this chat: a neutral figure. For the second, give `label="their name"`.
- Listing the person's computers yourself: place `<gugu-device-picker>`. gugu draws the list and remembers the pick.
- A `<select>` of `chats.members()` for "which member": place `<gugu-member-picker>`.
- A `<select>` of `listAgents()` for "which agent": place `<gugu-agent-picker>`. `listAgents` has no faces, and no agents of a computer that is off.
- Writing "3 minutes ago" yourself: it goes stale. `<gugu-time>` stays current, in the reader's language.
