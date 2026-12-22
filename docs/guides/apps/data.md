# The chat's files: open one, live

An App's data is files of the chat: everyone there sees the same thing, agents too, and it outlives the page. Read this to claim a file, name
it and open it. Listing, uploading and moving files: `apps/data/folder`.

More about data:

<!-- table: pages data -->
- `apps/data/cloud`: Your App's own part of gugu's cloud
- `apps/data/credentials`: A website's API, as the person
- `apps/data/folder`: The folder: list, watch, search, make, move, delete
- `apps/data/live`: JSON several people change at once
- `apps/data/messages`: The chats people are in, and what was said
- `apps/data/own`: Your App's own folder: what is not shared
- `apps/data/rules`: A chat folder's rules
- `apps/data/text`: Text several people type in: boxes and editors
- `apps/data/transfer`: Files in and out: upload, download, forward, open elsewhere
- `apps/data/working-copy`: A session's working copy and mounted folders
<!-- /table -->

## Example

Opens `.csv` files and shows them as a table. In `manifest.json`:

```json
{ "contributes": { "tabs": [{ "name": "main", "title": "CSV", "entry": "main.html", "opensFiles": { "chat": [".csv"], "session": [".csv"] } }] } }
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<p role="status" id="note"></p>
<table id="rows"></table>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const note = document.querySelector('#note')
const { file } = await gugu.getContext()
if (!file) note.textContent = 'Click a .csv file in the folder to open it here.'
else {
  const f = await gugu.files.open(file) // the person opened it with you: no permission needed
  const draw = () => {
    document.querySelector('#rows').replaceChildren(...f.text.trim().split('\n').map((line) => {
      const row = document.createElement('tr')
      row.append(...line.split(',').map((cell) => Object.assign(document.createElement('td'), { textContent: cell })))
      return row
    }))
  }
  f.onChange(draw)
  f.onStatus((status) => { note.textContent = { online: '', offline: 'Offline', gone: 'This file is gone' }[status] })
  draw()
}
```

## Which files open in you

<!-- table: manifest contributes.tabs opensFiles chatFile fileIcons -->
- `opensFiles`: The files it opens, by where they are: `{ "chat": [".vote.json"], "session": ["TODO.md"] }`.
- `chatFile`: The one file it shows when opened in a chat, kept for you out of sight.
- `fileIcons`: A PNG for a claim: `{ ".vote.json": "vote.png" }`.
<!-- /table -->

- A claim is a suffix in small letters (`.csv`), a file name (`TODO.md`) or a pattern (`todo-*.md`); `*` is any file, behind every other claim. Up to 16 each. The most specific wins, and the person's own choice wins over it.
  You are offered only where you declared: `chat`, `session`.
- A format of your own gets a suffix of its own (`.vote.json`), not `.json`. Keep fields you do not know: another version wrote them.
- `chatFile` is made as `{}` in the chat's hidden `.appdata/<App id>/`; opened in a chat, the page has it as `getContext().file`. Agents and links reach it still.
  Someone's work belongs in a file they can see.
- Put no data in the bundle. The first file comes with `app_install`'s `data` (`apps/publish/share`).

## Naming a file or a place

A place: `{ chat: ctx.chat.id }`, or `{ workspace: ctx.workspace.id }` for a session's working copy or a folder mounted on the chat
(`apps/data/working-copy`). A topic's files are its group's. A file: its entry, `getContext().file`, `{ chat, id }`, or `{ chat, name }`.

`getContext().file` needs no permission. Any other file of a chat the person is in: `files:write`, or `files:read` to read only.

## Opening

<!-- table: calls files.open -->
- `gugu.files.open(file: FileRef, options?: { readOnly?: boolean }): GuguTextFile | GuguJsonFile | GuguBinaryFile`: A file, live. `readOnly: true`: without taking part.
<!-- /table -->

`type` says what came: `text` (`apps/data/text`), `json` (`apps/data/live`) or `binary`. Text and JSON are live:

<!-- table: handle GuguLiveFile f -->
- `f.entry: Entry`: The file's entry.
- `f.readOnly: boolean`: Whether it can be changed here.
- `f.size: number`: In bytes.
- `f.status: 'online' | 'offline' | 'gone'`: `online`; `offline`: keep editing, it is sent when back; `gone`: deleted, or no longer yours to read.
- `f.saved: boolean`: Whether the server has everything.
- `f.presence: GuguPresence`: Who else has it open.
- `f.bytes(): Uint8Array`: Its content as UTF-8; JSON indented by two.
- `f.blob(): Blob`: The same, as a Blob.
- `f.onChange(handler: (change: { local: boolean; delta?: unknown[]; entry?: true }) => void): Off`: Any change, yours too (`local`). Text adds `delta`: retain, insert, delete.
- `f.onStatus(handler: (status: 'online' | 'offline' | 'gone') => void): Off`: `status` or `saved` moved.
- `f.onRefused(handler: (refused: { reason: 'too-large' | 'rate-limited' }) => void): Off`: `too-large`: your change was undone, tell the person. `rate-limited`: it is sent again by itself.
- `f.close()`: Lets go of this handle and its handlers.
<!-- /table -->

`offline` also after 10 s with no answer; it connects again by itself. A working copy's file put back on the disk is `online` again.

Everything else, a picture or a text over 1 MiB, is `binary` and does not follow changes:

<!-- table: handle GuguBinaryFile f -->
- `f.type: 'binary'`: `binary`.
- `f.entry: Entry`: The file's entry.
- `f.readOnly: true`: Always `true`: new content goes in with `files.replace`.
- `f.size: number | null`: In bytes; `null` on another machine until the first read.
- `f.bytes(): Uint8Array`: All of it.
- `f.blob(): Blob`: All of it, for `URL.createObjectURL`.
- `f.read?(offset?: number, length?: number): Uint8Array`: A stretch of a large file; `length` 512 KB unless you say. A file over 1 MiB or in a working copy has it.
- `f.close()`: Lets go of it.
<!-- /table -->

A chat's file read in stretches is the content you opened; once it changed, `content-changed`: open it again. Five idle minutes let it go.

## Errors

Every failure of a `gugu` call is an `Error` with a `code`:

<!-- table: errors -->
- `denied`: a permission you have not got (or had taken back), a click or key missing, or not the reader's to do. A folder rule says so in `detail`
- `invalid`: the call is wrong: the message says how
- `failed`: anything else
- `not-found`: not there, or not yours to see
- `ambiguous`: a name several files have, or an `old` text found more than once
- `name-taken`: a file of that folder has the name, in any case
- `read-only`: the file refuses every change: `files.copy` it
- `content-changed`: it changed since you read it: read again, merge, save
- `too-large`: over the limit: an upload 25 MB, a forward from a working copy 512 MiB, a call to another computer 1 MB, an App data file 8 MB
- `rate-limited`: too often: later ones go through
- `unavailable`: it is there, but cannot be reached or read now: try later. A call to another computer may still have run. With `detail.reason` `transfer-full` a transfer allowance is used up (`detail.scope`, `detail.kind`): asking again before it resets gets the same answer, so do not retry it on your own. With `detail.reason` `no-live-documents` the requested file needs a document service that this installation does not run. Do not retry. Markdown documents open as read-only snapshots here
- `not-installed`: that computer has not got your App
- `version-mismatch`: that computer has another version of it
- `machine-outdated`: that computer's gugu is too old for the call; `detail.machine` names it, and gugu offers the update
- `elsewhere`: the file is on another computer, with nothing here to open it through
<!-- /table -->

`file-unavailable`: `files.open` had no answer in 10 s.

## Common mistakes

- `f.text` read from a picture. Look at `f.type` first, or use `f.bytes()`.
- A file kept by name. It can be renamed: keep `f.entry.id`.
- A picture drawn from a link. `URL.createObjectURL(await f.blob())`.
