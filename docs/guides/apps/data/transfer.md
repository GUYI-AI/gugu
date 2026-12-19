# Files in and out: upload, download, forward, open elsewhere

Read this when your App takes files from the person, gives them out, or shows one in another App. Listing and moving them: `apps/data/folder`.

## Example

A picture that can be replaced, saved and opened. In `manifest.json`:

```json
{ "permissions": { "capabilities": ["files:read", "files:write"] } }
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<div class="row"><button class="primary" id="add">Add a picture</button><button id="crop">Crop</button></div>
<img id="picture" alt="">
<div class="row"><button id="save">Save as…</button><button id="open">Open</button></div>
<p role="alert" id="error"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const $ = (selector) => document.querySelector(selector)
const onClick = (id, act) => $(id).addEventListener('click', () => act().catch((error) => { $('#error').textContent = error.message }))
const { chat } = await gugu.getContext()
let entry
async function show(next) {
  entry = next
  const f = await gugu.files.open(entry)
  $('#picture').src = URL.createObjectURL(await f.blob())
}
onClick('#add', async () => {
  const [added] = await gugu.files.upload({ chat: chat.id }) // no file given: the person picks; none: []
  if (added) await show(added)
})
onClick('#crop', async () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 200, height: 200 })
  canvas.getContext('2d').drawImage($('#picture'), 0, 0)
  const cropped = await new Promise((done) => canvas.toBlob(done))
  await show(await gugu.files.replace(entry, cropped, { expectedUpdatedAt: entry.updatedAt }))
})
onClick('#save', () => gugu.files.download(entry))
onClick('#open', () => gugu.files.openWith(entry))
```

## The calls

<!-- table: calls files.upload files.replace files.download files.forward files.openWith files.openers files.keep -->
- `gugu.files.upload(place: Place & { folder?: string | Entry }, file?: Blob | Blob[], options?: { sourceMessageIds?: string[]; keep?: 'temporary' | 'permanent'; readOnly?: boolean; replace?: boolean } & Progress): Entry[]` (needs `files:write`): No `file`: the person picks, in a click or key (`[]`: none). A `File`, a named `Blob` or a list: no click needed. `keep`, `readOnly`: the chat's copies. A working copy takes `replace`, `onProgress` and `signal`.
- `gugu.files.replace(file: FileRef, content: Blob, options?: { expectedUpdatedAt?: string }): Entry`: New content for the same file. A chat's file needs `expectedUpdatedAt: entry.updatedAt`.
- `gugu.files.download(files: FileRef | FileRef[], options?: Progress): boolean | number` (in a click or key; a page only): The save dialog. One: `true` once saved. Several: how many. A working copy's folder is saved whole.
- `gugu.files.forward(files: FileRef | FileRef[], options?: Progress)` (in a click or key; a page only): gugu's forward page; what is sent, and to whom, is the person's.
- `gugu.files.openWith(file: FileRef | { workspace: string; folder: string }, options?: { with?: string; at?: Record<string, string>; peek?: boolean; tab?: string; intent?: 'navigate' | 'newTab' | 'beside'; among?: Entry[]; origin?: Box })` (in a click or key; a page only): The file in the App a click opens it with; `with`: a row of `openers`, what the person picked.
- `gugu.files.openers(file: FileRef): { id: string; label: string }[]` (needs `files:read`; a page only; API 86): 「打开方式 ›」: the Apps that open it, then this computer's programs for it (one row per name) and its file manager (`finder`). An App's row is `app:<tab kind>`. A working copy's folder: `{ workspace, id: '.' }` the whole.
- `gugu.files.keep(files: FileRef | FileRef[], how: 'temporary' | 'permanent'): { changed: number }` (needs `files:write`): How long the cloud copy of the person's own upload stays.
<!-- /table -->

- A chat's file is up to 25 MB; forwarding from a working copy up to 512 MiB. Larger: `too-large`.
- `sourceMessageIds`: the messages the file came from; `gugu.showMessage` goes back to them.
- `readOnly: true`: nobody can ever change it.

`openWith`:

- `with`: a row of `files.openers`, the one the person picked: that App, or that program, the file manager among them. A chat's file goes to a program as the person's own copy in Downloads. Else the App that claims it; none: gugu's preview, or its details. Gone, or not yours to read: `not-found`.
- `intent`: `navigate` (unless you say), `newTab` (a double click), `beside`. `peek: true`: beside your page, left as it is. A mounted folder's file always opens so.
- `at`: the place in it, as that App's `onLink` query.
- `tab`: a tab of your own that claims the file, instead of the person's choice. A chat's file only, without `with`.
- `among`: the files it was picked from, in your order, to leaf through. `origin`: the picture's box on your page, to grow from (both API 57).

## Common mistakes

- `files.replace` with an old `updatedAt`: `content-changed`. Look at what changed, take the new entry, then replace.
- The picker opened after a long wait: the click is over, `denied`.
- A file shown by your own copy of another App. `openWith`.
