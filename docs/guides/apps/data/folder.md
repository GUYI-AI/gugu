# The folder: list, watch, search, make, move, delete

Read this for an App that works on many files of a chat, and makes or moves them. Opening one: `apps/data`.
Uploading, downloading and opening one in another App: `apps/data/transfer`.

## Example

The chat's pictures, newest first, kept current. In `manifest.json`:

```json
{ "permissions": { "capabilities": ["files:read", "files:write"] } }
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<ul class="list" id="files"></ul>
<p role="alert" id="error"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const say = (error) => { document.querySelector('#error').textContent = error.message }
const { chat } = await gugu.getContext()
async function draw() {
  const entries = (await gugu.files.list({ chat: chat.id })).filter((entry) => entry.contentType.startsWith('image/'))
  const mayDelete = await gugu.files.canDelete(entries)
  document.querySelector('#files').replaceChildren(...entries.map((entry, index) => {
    const row = document.createElement('li')
    const name = Object.assign(document.createElement('strong'), { textContent: entry.displayName })
    const remove = Object.assign(document.createElement('button'), { textContent: 'Delete', disabled: !mayDelete[index] })
    remove.addEventListener('click', () => gugu.files.remove(entry).catch(say))
    row.append(name, remove)
    return row
  }))
}
gugu.files.onChanged({ chat: chat.id }, () => draw().catch(say)) // your own changes too
draw().catch(say)
```

## Listing and watching

<!-- table: calls files.list files.search files.recent files.onChanged files.canDelete files.viewPreferences -->
- `gugu.files.list(place: Place & { folder?: string | Entry; kind?: 'folder'; name?: string; limit?: number; offset?: number }): Entry[]` (needs `files:read`): Everything in the place, or one folder: `folder` a path, an id or its entry, `''` the top. A chat also takes `kind: 'folder'`, a piece of a `name`, and `limit` (1–1000) with `offset`, newest change first. A working copy lists one folder at a time.
- `gugu.files.search(options?: { query?: string; suffixes?: string[]; limit?: number }): Entry[]` (needs `files:read`): Across every chat the reader is in: `query` a piece of the path, `suffixes` like `['.md']`, `limit` 1–200 (50). Entries add `chatName`.
- `gugu.files.recent(options?: { limit?: number }): Entry[]` (needs `files:read`): What this person opened last, with `openedAt`.
- `gugu.files.onChanged(place: Place & { folder?: string; id?: string }, handler: (change: ExtensionFileChangeBatch) => void): Off` (needs `files:read`): A chat: `{ kind: 'entries', entries, gone }`. A working copy (`folder`: below it only; `id`: one file): `{ kind: 'changes', changes }`, or `{ kind: 'resync' }`: read again.
- `gugu.files.canDelete(files: FileRef | FileRef[]): boolean[]` (needs `files:read`): Whether the reader may delete each, in order: ask as a menu opens, or before deleting several.
- `gugu.files.viewPreferences(place: { chat: string }, options?: { showAppData?: boolean }): { showAppData: boolean }` (needs `files:read`): Whether the person sees App data in that chat's folder; with `showAppData`, set it.
<!-- /table -->

## Making and moving

<!-- table: calls files.create files.mkdir files.rename files.move files.copy files.remove -->
- `gugu.files.create(at: Place & { name: string; folder?: string | Entry }, content: string | object, options?: { sourceMessageIds?: string[]; ifExists?: 'use'; readOnly?: boolean }): Entry` (needs `files:write`): A new file: text, or an object for `.json`. A taken name gets ` (2)`; `ifExists: 'use'` (API 39) answers the file already there.
- `gugu.files.mkdir(at: Place & { path: string }): Entry` (needs `files:write`): A folder, with the ones above it; one already there is answered.
- `gugu.files.rename(file: FileRef, name: string): Entry` (needs `files:write`): A new name in the same folder; in a working copy a path moves it.
- `gugu.files.move(file: FileRef, to: { folder?: string | Entry; name?: string }): Entry` (needs `files:write`): Into another folder, renamed too when `name` is given.
- `gugu.files.copy(file: FileRef, options?: { name?: string; folder?: string }): Entry` (needs `files:write`; API 71): A writable copy, beside it unless `folder` says.
- `gugu.files.remove(file: FileRef)` (needs `files:write`): A file, or a folder with all in it.
<!-- /table -->

A name the folder has, in any case: a new file gets ` (2)`, a rename or a move is `name-taken`. Folders on the way are made. gugu's 附件 folder
(`systemRole`) stays put. An entry with `readOnly` was fixed when it was made: copy it.

## An entry

<!-- table: fields AppFileEntry -->
- `metadata?`: What Apps and gugu keep beside it; you never set it.
- `id: string`: A chat file's id; in a working copy, its path.
- `chat?: string`: The chat it is in.
- `workspace?: string`: Or the working copy.
- `name: string`: As stored.
- `savedName: string`: What a saved copy is called.
- `contentType: string`: Its media type.
- `type: 'text' | 'json' | 'binary' | 'folder'`: A folder is listed, never opened.
- `parentId: string | null`: Its folder's id; `null`: the top.
- `absolutePath?: string`: In a working copy: on its machine.
- `gitStatus?: string`: In a working copy: what git says when it changed.
- `path: string`: From the top of its folder.
- `systemRole: 'attachments' | null`: `attachments`: gugu's own 附件 folder, which stays put.
- `suffix: string`: What it is known by: `.vote.json`.
- `displayName: string`: To show: without the suffix an App claims.
- `claimedBy`: The App that opens it: `{ id, name, icon }`.
- `appState: boolean`: App data, hidden in the folder.
- `size: number | null`: In bytes; `null`: not known yet.
- `storedOn?`: Kept on the machine that sent it: `{ machine, owner, mine, online? }`; it opens while that is on.
- `keep?`: From `list`: when its cloud copy goes (`expiresAt`, `null`: it stays) and whether it is yours; `null`: no cloud copy.
- `availability?: 'available' | 'expired' | 'deleted' | 'unavailable'`: Absent: not known.
- `expiredAt?: string | null`: When it expired.
- `childCount?: number`: From `list`: a folder's items, counted to 1000.
- `symlink?: true`: In a working copy.
- `readOnly: boolean`: Fixed when made: copy it to change it.
- `createdAt: string | null`: ISO time.
- `updatedAt: string | null`: What `files.replace` checks.
- `createdBy`: `{ id, name, kind: 'human' | 'agent' | 'system' }`.
- `updatedBy`: The same, who changed it last.
- `sourceMessageIds: string[]`: The messages it came from, for `showMessage`.
- `clashWith?: string | null`: From `upload`: the file that already had the name.
- `chatName?: string`: From `search` and `recent`.
- `openedAt?: string`: From `recent`.
<!-- /table -->

## Common mistakes

- Asking again and again whether something changed. `gugu.files.onChanged`.
- `JSON.stringify` around `files.create`'s content. A `.json` file takes the object.
- Files your App made and no longer needs, left behind. Remove your own, or ask.
