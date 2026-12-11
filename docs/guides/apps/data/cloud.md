# Your App's own part of gugu's cloud

For an App with its own tables in gugu's database, reached as the person signed in. Only an App installed from the market has it. Everything else keeps its data in the chat's files (`apps/data`).

## Example

A seat list that follows the database. `main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<p id="left"></p>
<button class="primary" id="take">Take a seat</button>
<p role="alert" id="error"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
// The App's id is seat-map, so its functions are public.seat_map_*.
const draw = async () => {
  const { left } = await gugu.cloud.read('seat_map_left')
  document.querySelector('#left').textContent = `${left} seats left`
}
document.querySelector('#take').addEventListener('click', async () => {
  try {
    await gugu.cloud.write('seat_map_take', { seats: 1 })
  } catch (error) {
    document.querySelector('#error').textContent = error.message === 'sold_out' ? 'Nothing left.' : error.message
  }
})
await gugu.cloud.on('gugu:seat-map:seats', 'changed', () => draw().catch((error) => gugu.reportError(error.message)))
await draw()
```

## The calls

<!-- table: calls cloud.read cloud.write cloud.on -->
- `gugu.cloud.read(name: string, args?: Json)` (API 31): What your database function returns. Over GET: it must be STABLE or IMMUTABLE.
- `gugu.cloud.write(name: string, args?: Json)` (in a click or key; not in the background page; API 31): A function that writes. On a page in a click or key; in a program for the calling agent.
- `gugu.cloud.on(topic: string, event: string, handler: (heard: { subscribed: true } | { payload: Json }) => void): Off` (a page only; API 31): A broadcast on your topic: `{ payload }`, or `{ subscribed: true }` each time it is (re)joined: read again then.
<!-- /table -->

- Functions are `public.<App id>_*`, with `_` for each `-` of the id; topics `gugu:<App id>:…`. Any other is `denied`, and so is an App installed from a folder, a chat or a fork.
- Who may see and do what is the database's to check, in the function and in the policy on `realtime.messages`. A refusal's `error.message` is its reason word: say it in your own words.
- An argument that is `null` or absent is the function's default.
- `cloud.write` on a page an agent works does nothing and answers `null`. In a tool's call it is for the calling agent: pass `agent` from the call (`apps/agents`), never an id from the arguments.
- A broadcast missed while away is not kept: `{ subscribed: true }` comes each time the topic is joined again, and you read then.

The person picks one of their agents for it: `gugu.pickAgent` (`apps/agents/hand-over`). An agent woken from the cloud: `apps/agents/follow`.

## Common mistakes

- Reading every few seconds. `gugu.cloud.on`, and read when it tells you.
- Writing what moves something of the person's without showing it first. Draw your own confirmation.
