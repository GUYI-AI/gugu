# Banners from your App

Use a system banner only when the person must do something and is looking elsewhere. Progress and done things are a badge (`gugu.setTabBadge`, `apps/ui/tab`). Not on a phone: an App with `phone` in its `platforms` is refused when it asks for `notifications`.

## Example

It is your turn. In `manifest.json`:

```json
{ "permissions": { "capabilities": ["notifications"] } }
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<p id="turn" role="status"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const { file } = await gugu.getContext()
const f = await gugu.files.open(file)
let last = f.data.turn
f.onChange(async () => {
  const { turn } = f.data
  if (turn === last) return
  last = turn
  const mine = turn === f.presence.self.userId
  document.querySelector('#turn').textContent = mine ? 'Your move' : 'Waiting'
  const { layout } = await gugu.getContext()
  if (!mine || layout?.visible) return // they are looking at it
  await gugu.notify({ title: 'Your move', tag: f.entry.id, open: { file: f.entry } }).catch((error) => gugu.reportError(error.message))
})
gugu.onNotificationClicked(({ tag }) => { if (tag === f.entry.id) document.querySelector('#turn').scrollIntoView?.() })
```

## The calls

<!-- table: calls notify onNotificationClicked -->
- `gugu.notify(banner: { title: string; body?: string; tag?: string; data?: unknown; open?: { session: string; tab?: string } | { chat: string } | { file: FileRef } })` (needs `notifications`; not on a phone): A banner under your App's name; 10 a minute. The same `tag` updates one. `open`: what a click opens, else your own page. A program has it from API 84.
- `gugu.onNotificationClicked(handler: (click: { tag?: string; data?: unknown }) => void): Off` (not on a phone, not in a program): Yours was clicked: the background page and the page it opened hear it.
<!-- /table -->

`open`: `{ session, tab? }`, your tab there (back to the one that posted: `{ session: ctx.workspace.sessionId, tab: 'main' }`); `{ chat }`, you in its panel; `{ file }`, where it lives. The page a click opens hears the click too.

It is refused when the person switched banners off for you: show it on the page.

## Common mistakes

- A banner for each change. One, with a `tag`.
