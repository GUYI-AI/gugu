# Agents that follow a change

Read this when an agent should act on something that happens in your App: its card was moved, it is its turn. The agent asks to be told; the page that makes the change tells it. Also: how a page hears
that a tool changed something.

## Example

The tool that follows, `tools.js`:

```js
export const follow = {
  description: 'Be told when a card on this board changes.',
  inputSchema: { type: 'object', required: ['board', 'card'], properties: {
    board: { type: 'string', format: 'gugu-file' }, card: { type: 'string' } } },
  async run({ board, card }, { agent }) {
    const f = await gugu.files.open({ id: board })
    if (!f.data.followers[card]) f.data.followers[card] = {}
    f.data.followers[card][agent] = true
    return `following ${card}`
  },
}
```

The page, in the group-json template, with `chat:relay`. `app.js`:

```js
import { f, me, $, html, render } from '/_gugu/1/glue.js'

const { chat } = await gugu.getContext()
$('#shared').addEventListener('click', async (event) => {
  const id = event.target.closest('[data-done]')?.dataset.done
  if (!id) return
  f.data.cards[id].done = true
  for (const agent of Object.keys(f.data.followers[id] ?? {})) {
    if (agent === me) continue // who did it knows
    await gugu.dispatch(`"${f.data.cards[id].title}" is done.`, { to: { chat: chat.id, member: agent }, refs: [{ file: f.entry }] })
      .catch((error) => gugu.reportError(error.message))
  }
})
const draw = () => render($('#shared'), html`<ul class="list">${Object.entries(f.data.cards).map(([id, card]) => html`
  <li data-key="${id}"><strong>${card.title}</strong><button data-done="${id}" ${card.done ? 'disabled' : ''}>Done</button></li>`)}</ul>`)
f.onChange(draw)
draw()
```

Tell from the page that made the change, inside what made it: every open page hears `onChange`, so telling there tells once for each.

## A page that hears a tool

A file tells by itself (`f.onChange`). For anything else, such as your program's folder:

<!-- table: calls onProgramNotification -->
- `gugu.onProgramNotification(handler: (note: { server: string; method: string; params?: unknown }) => void): Off` (needs `agents:tools`; not in a program): Your program said something. After a `tools.js` call: `tools/called`, `{ tool }`.
<!-- /table -->

```js
gugu.onProgramNotification(({ method, params }) => {
  if (method === 'tools/called' && params.tool === 'record') draw()
})
```

A `tools.js` sends it after each call that answered. A program of your own sends an MCP notification itself, after the work. It runs while something is using it, and stops after five idle minutes.

## Woken from the cloud

For an App with its part of the cloud (`apps/data/cloud`): the database delivers to an agent (`agent.deliver` with `source`, your App's id), and gugu asks your `tools.js` what to hand it, then and later. Export these three, each with
`_meta: { ui: { visibility: ['app'] } }`:

- `inbox_pull({ agent })` → `[{ key, seq, actor_user_id, actor_name, actor_is_agent, created_at, ref, context, arrival, content }]`. `arrival` says how to answer: your tools by their full name.
- `inbox_ack({ agent, key, seq })`: the agent has it.
- `inbox_failed({ agent, key?, command?, state, error })`: it could not be handed over.

Where the App is off or not installed, the owner sees it on the agent's page, and it is tried again once it is there.

## Common mistakes

- Telling every agent of the chat. Only those it concerns.
- The state in the message. The message says what happened; the file holds it.
