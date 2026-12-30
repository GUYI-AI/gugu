# A session's working copy and mounted folders

Read this for an App that works on files on a computer: the folder a session works in, or one mounted on a chat. The calls are those of `apps/data` and
`apps/data/folder`, with the place `{ workspace: ctx.workspace.id }`, or `ctx.chat.folders[].workspace`. Below is what differs.

## Example

A plain editor for any text, however large. In `manifest.json`:

```json
{
  "permissions": { "capabilities": ["files:read", "files:write"] },
  "contributes": { "tabs": [{ "name": "main", "title": "Edit", "entry": "main.html", "opensFiles": { "session": [".log", ".conf"] } }] }
}
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<button class="primary" id="save" disabled>Save</button>
<p role="status" id="note"></p>
<textarea id="pad" rows="30" aria-label="Text"></textarea>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const [save, note, pad] = ['#save', '#note', '#pad'].map((selector) => document.querySelector(selector))
const { file, tabId } = await gugu.getContext()
const dirty = async (is) => {
  save.disabled = !is
  await gugu.setTabDirty(tabId, is) // a dot on the tab, and gugu asks before closing it
}
async function read() {
  const { content, truncated, binary, exact } = await gugu.files.readText(file)
  pad.readOnly = Boolean(truncated || binary || exact === false)
  pad.value = content
  note.textContent = truncated ? 'Too large to show.' : binary ? 'This is not text.' : ''
}
pad.addEventListener('input', () => dirty(true))
save.addEventListener('click', async () => {
  try {
    await gugu.files.writeText(file, pad.value)
    await dirty(false)
  } catch (error) {
    // Someone else saved: what you typed stays here. Read again only when the person says so.
    note.textContent = error.code === 'content-changed' ? 'The file changed on disk. Copy your text, then reopen it.' : error.message
  }
})
await read()
```

## What differs from a chat's folder

- An entry's `id` is its path. It has `absolutePath`, and `gitStatus` when git says it changed.
- `files.list` gives one folder, never the whole tree. `files.onChanged({ workspace, folder })` tells of what is below `folder`; with `id`, of that file. `resync`: anything may have
  changed. Folders search skips (`node_modules`) are only told of when you write there, and a file outside the working copy on another computer never.
- A taken name is `name-taken`, also for `create` and `upload`; `upload` with `replace: true` writes over it. Uploads have no size limit, are told by `onProgress`
  (bytes done, total) and stopped by `signal`, leaving nothing. So are downloads; a folder downloads whole, `{ skipped }`: its links left out.
- `files.remove` takes a folder with all in it, and a link rather than what it points at.
- `files.openWith({ workspace, folder })` shows the folder in Files.
- A session on another of the person's computers needs `files:read:all-machines` too. The call is done there. A folder mounted from another computer is only read.
- gugu's own panes follow a file you rename, move or remove.

## Reading and saving a text whole

`files.open` is live up to 1 MiB, on this computer. For a larger text, JSON that is no object, another computer, or a path outside the working copy:

<!-- table: calls files.readText files.writeText files.exists files.draft files.draftWithBase -->
- `gugu.files.readText(file: FileRef, options?: { maxBytes?: number; onProgress?: (done: number, total: number) => void }): AppFileText` (not on a phone): A text whole: up to 20 MiB, or `maxBytes` (at most 100 MiB). `onProgress` on a page.
- `gugu.files.writeText(file: FileRef, text: string): { entry: Entry }` (not on a phone): Saves over what `readText` read.
- `gugu.files.exists(file: FileRef): boolean` (not on a phone): Whether it is there now.
- `gugu.files.draft(file: FileRef, text?: string | null, options?: { base?: string }): string | null`: Unsaved edits, kept on the file's machine for after a crash: no `text` reads them, `null` drops them. `base`: the file's text they were typed against.
- `gugu.files.draftWithBase(file: FileRef): { text: string; base: string | null } | null` (API 86): The same edits with that text (`base: null` where the writer gave none).
<!-- /table -->
<!-- table: fields AppFileText -->
- `entry`: The file's entry.
- `content: string`: The text.
- `binary?: true`: It is not text.
- `exact?: boolean`: `false`: another encoding, which saving would change: show it read-only.
- `truncated: boolean`: Over the limit: no content.
- `totalSize: number`: In bytes.
<!-- /table -->

`getContext().file` needs no permission and may be an absolute path; any other absolute path is `denied`. A file deleted since is made again by `writeText`.

Unsaved edits: `gugu.setTabDirty` (`apps/ui/tab`). When the person answers Save or Discard, `gugu.onCommand` hears `gugu.file.save:<tabId>` or
`gugu.file.discard:<tabId>`: do it, then call `setTabDirty` again.

## On this computer

<!-- table: calls files.reveal files.openInApps files.openIn files.terminalOffer files.openTerminal -->
- `gugu.files.reveal(file: FileRef)` (needs `files:read`; a computer's page only): Shows it in this computer's file manager.
- `gugu.files.openInApps(): { id: string; label: string }[]` (needs `files:read`; a computer's page only): The programs of this computer a working copy's folder can open in.
- `gugu.files.openIn(folder: FileRef, app: string)` (needs `files:read`; in a click or key; a computer's page only): Opens a folder in one of them; `{ workspace, id: '.' }` the whole working copy. A file's programs are gugu's own rows in `showContextMenu` with that file.
- `gugu.files.terminalOffer(place: { workspace: string }): { ok: true } | { ok: false; reason: string } | null` (needs `files:read`; a computer's page only; API 80): Whether a terminal can open in a chat's mounted folder: `{ ok: false, reason }` why not; `null`: not offered here.
- `gugu.files.openTerminal(place: { workspace: string })` (needs `files:read`; in a click or key; a computer's page only; API 80): gugu's terminal, in that folder.
<!-- /table -->

A context menu's item with `program: id` shows that program's icon (API 51).

## The selection menu

On any page that shows an opened file, a chat's too.

<!-- table: calls files.showSelection files.showSelectionBar -->
- `gugu.files.showSelection(selection: (Selection & { file: FileRef; rect: Box }) | null)` (a page only; API 60): gugu's selection menu (Copy, Cite, Comment) over a selection in an opened file; `null` takes it away. `rect` in CSS px.
- `gugu.files.showSelectionBar(bar: { rect: Box | null; items: ({ id: string; label?: string; icon?: string; title?: string; shortcut?: string; divided?: boolean } | { text: string })[]; onPress(id: string): void } | null)` (a page only; API 83): gugu's selection bar with your own buttons, over what the page picked or edits (`rect`; `null`: docked at the bottom), in place of the selection menu; a press calls `onPress(id)`; `null` takes it away. `icon` is a `<gugu-icon>` name.
<!-- /table -->

`places`: 1 to 8 `{ at, label? }`; lines are `{ at: { lines: '3-4' } }`, anything else has a `label` in the reader's language. `text`: what Copy copies. Call it again as the
selection moves or scrolls. Cite puts the words and the places into the conversation's box; Comment lets the person add a line and send. Which are there depends on the page's conversation and the file. It is not drawn while the person still
selects, nor on a page an agent works (`denied`).

Your own buttons go on the same bar with `showSelectionBar` (API 83): an editor's marks (bold, italic) over a selection
being edited, or what can be done with what the page picked. It is drawn in the selection menu's place and look, and in
its stead while shown: never two bars. `rect: null` docks it at the bottom (what was picked is out of view; a finger's
layout). Call it again as the pick moves; the same items only move it.

## Common mistakes

- Saving after `content-changed` by writing again: the other change is gone. Read, merge, save.
- `exact: false` saved: the file's encoding changes. Show it read-only.
