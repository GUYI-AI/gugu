# Menus, dialogs, toasts, the clipboard and Back

Read this before you draw a menu, a dialog or a notice of your own: gugu has them, over the whole window.
`alert`, `confirm` and `prompt` do not work in an App.

## Example

Cards with a right-click menu, and a dialog for a new one. `main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<button class="primary" id="new">New card</button>
<ul class="list" id="cards"></ul>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const list = document.querySelector('#cards')
function add(title) {
  const row = document.createElement('li')
  row.textContent = title
  row.addEventListener('contextmenu', async (event) => {
    event.preventDefault()
    const picked = await gugu.showContextMenu({ x: event.clientX, y: event.clientY, items: [
      { id: 'copy', label: 'Copy title' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete', danger: true },
    ] })
    if (picked === 'copy') await gugu.clipboard.writeText(title)
    if (picked === 'delete') {
      row.remove()
      await gugu.toast('Card deleted')
    }
  })
  list.append(row)
}
document.querySelector('#new').addEventListener('click', async () => {
  const card = await gugu.modal.open({ entry: 'new.html', title: 'New card', size: 'sm', data: { title: 'Untitled' } })
  if (card) add(card.title) // null: cancelled
})
```

The dialog's page, `new.html`:

```html
<!doctype html>
<meta charset="utf-8">
<form class="stack"><label>Title <input name="title" required></label><button class="primary">Create</button></form>
<script type="module" src="new.js"></script>
```

`new.js`:

```js
const form = document.querySelector('form')
form.elements.title.value = (await gugu.getContext()).modal.data.title
form.addEventListener('submit', (event) => {
  event.preventDefault()
  gugu.modal.close({ title: form.elements.title.value })
})
```

## Menus

<!-- table: calls showContextMenu onCommand -->
- `gugu.showContextMenu(menu: { x: number; y: number; items: MenuItem[]; file?: Entry; selection?: Selection; place?: { at: Record<string, string> } }): string | null` (a page only): gugu's menu at `x`, `y`: the picked id, or `null`. `file`: with gugu's own rows for a file you show (API 68).
- `gugu.onCommand(handler: (id: string) => void): Off` (a page only): One of your manifest's `menu` or `toolbar` entries was picked: its id. The pick is a click.
<!-- /table -->
<!-- table: manifest contributes.tabs menu toolbar -->
- `menu`: Up to 8 `{ "id", "title" }` in the tab's right-click menu.
- `toolbar`: Up to 6 in its header.
<!-- /table -->

An item: `{ id, label }` with any of `enabled`, `checked`, `danger`, `title`, `hotkey`, `person` (`user:<uuid>`: their face), `items` (a submenu),
`fold` (under More) and `alone` (its label in place of a submenu of one row); or `{ type: 'separator' }`.

A right click on a file you show gets gugu's file menu: pass `file` (its entry), `selection` (the person's real one, never one made
for the press) and `place` (`{ at }` under the pointer, where its link points). A selection can contain just `places`, such
as an empty range or a chart on a slide. In a conversation, gugu offers Cite and Comment for the selection, or Quote File
when nothing is selected. Copy needs text. The host also provides links and editing actions before your `items`.
Never draw a file's menu yourself.

## Dialogs, toasts, the clipboard

<!-- table: calls modal.open modal.close toast clipboard.writeText -->
- `gugu.modal.open(options: { entry: string; title: string; size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'; data?: unknown })` (a page only): Your page in gugu's dialog: what it was closed with, or `null` when the person cancelled. It reads `data` as `getContext().modal.data`.
- `gugu.modal.close(result?: unknown)` (a page only): On the dialog's page: closes it with a result.
- `gugu.toast(text: string)` (a page only; API 44): One line in gugu's toast, up to 80 characters, every 2 s at most, while your page has the focus.
- `gugu.clipboard.writeText(text: string)` (in a click or key; a page only): Onto the person's clipboard.
<!-- /table -->

The dialog's page is another HTML file of yours, with the same place and permissions; on a phone it fills the screen. gugu handles Escape,
Tab, Back and the focus. A `<dialog>` of your own stays inside your panel.

## Back

<!-- table: calls navigation.go navigation.onBack -->
- `gugu.navigation.go(delta: -1 | 1): boolean` (a page only; API 30): Back or forward in this tab's history; whether it moved. `getContext().navigation` says what it can.
- `gugu.navigation.onBack(handler: () => void): () => Promise<void>` (a page only): The phone's Back is your own step (a folder up) until the answer is called. A computer never calls it.
<!-- /table -->

## Common mistakes

- A call marked "in a click or key" after a long wait: the press is over. Read first, or let a second press do it.
- A dialog that needs an answer nobody can give: closing it answers `null`.
