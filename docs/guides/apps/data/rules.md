# A chat folder's rules

A chat can say what may be done in its folder: no renames under a path, names of one form. The server checks every write there, whoever makes it. Read this when your App
writes into people's folders, or shows or changes the rules.

## Example

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<textarea id="rules" rows="12" aria-label="Rules"></textarea>
<button class="primary" id="save">Save</button>
<p role="status" id="note"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const [rules, save, note] = ['#rules', '#save', '#note'].map((selector) => document.querySelector(selector))
const place = { chat: (await gugu.getContext()).chat.id }
let read = await gugu.files.rules(place)
rules.value = read.rules
rules.readOnly = save.disabled = !read.canEdit
save.addEventListener('click', async () => {
  try {
    read = await gugu.files.setRules(place, rules.value, { revision: read.revision })
    note.textContent = 'Saved'
  } catch (error) {
    const { detail } = error
    note.textContent = detail?.reason === 'rules-syntax' ? `Line ${detail.line}: ${detail.message}`
      : error.code === 'content-changed' ? 'Someone changed the rules meanwhile. Reopen this page.' : error.message
  }
})
```

## The calls

<!-- table: calls files.rules files.setRules -->
- `gugu.files.rules(place: { chat: string }): AppFolderRules` (needs `files:read`; API 74): The folder's rules.
- `gugu.files.setRules(place: { chat: string }, rules: string, options?: { revision?: number }): AppFolderRules` (needs `files:write`; API 74): Replaces the whole text; `''` ends them. `revision`: the one `rules` answered.
<!-- /table -->
<!-- table: fields AppFolderRules -->
- `chat: string`: Whose folder it is: a topic's is its group's.
- `rules: string`: The text; `''`: none.
- `revision: number`: What `setRules` takes.
- `updatedAt: string | null`: When they changed.
- `canEdit: boolean`: Whether the reader may change them.
<!-- /table -->

Everyone in the chat reads them. A group's owner and admins change them; in a private chat, either side. Anyone else is `denied`.

## When a rule refuses you

`create`, `upload`, `rename`, `move`, `remove`, `copy` and `replace` throw `denied` with `error.detail`: `{ reason: 'folder-rule', op, path, match, line, rule, message? }`. `message` is what the rule's author
wrote for people: show `detail.message ?? detail.rule`.

## The language

```
match "/contracts/**" {
  deny create, rename if kind != "folder" && !name.matches(r"^[0-9]{8}-.+\.pdf$") : "Name contracts 20261204-title.pdf"
  deny delete unless actor.role in ["owner", "admin"]
}
```

The operations are `create`, `rename`, `move` and `delete`. Agents read and change the rules with the Files App's `workspace__rules`, whose description teaches the whole language.

## Common mistakes

- "Permission denied" shown for a refused name. The rule says what to do: show its words.
- `setRules` without `revision`: it writes over what someone else just changed.
