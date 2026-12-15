# JSON several people change at once

A JSON file of the chat is your App's shared state: write it as any object, and it is everyone's. Read this for anything several people or agents
change together. Claiming and opening the file: `apps/data`.

## Example

A board. In the group-json template, `app.js`:

```js
import { f, $, html, render } from '/_gugu/1/glue.js'

if (!f.data.cards) f.data.cards = {}
const input = Object.assign(document.createElement('input'), { placeholder: 'New card' })
input.addEventListener('change', () => {
  f.data.cards[crypto.randomUUID()] = { title: gugu.text(input.value), column: 'todo', at: Date.now() }
  input.value = ''
})
$('#controls').append(input) // a draft stays out of what draw() redraws
$('#shared').addEventListener('click', (event) => {
  const move = event.target.closest('[data-move]')
  if (move) f.data.cards[move.dataset.move].column = 'done'
})
function draw() {
  const cards = Object.entries(f.data.cards).sort(([, a], [, b]) => a.at - b.at)
  render($('#shared'), html`${['todo', 'done'].map((column) => html`<h3 data-key="${column}">${column}</h3>
    <ul class="list" data-key="${column}-cards">${cards.filter(([, card]) => card.column === column).map(([id, card]) => html`
      <li data-key="${id}"><strong>${card.title}</strong><button data-move="${id}">Done</button></li>`)}</ul>`)}
    <p class="muted">${f.presence.others.map((other) => other.name).join(', ')}</p>`)
}
f.onChange(draw)
f.presence.onChange(draw)
draw()
```

`render` and `html` are gugu's `glue.js`: others' words go in as text, rows are kept by `data-key`, and the box someone types in keeps its text and caret.

## The handle

Also what `apps/data` lists for every live file.

<!-- table: handle GuguJsonFile f -->
- `f.type: 'json'`: `json`.
- `f.data: Json`: The file's object, live: read it, write it, spread it.
- `f.transact(fn: () => void)`: Several writes as one change.
- `f.toJSON(): Json`: A plain copy; `structuredClone(f.data)` throws.
- `f.text: string`: The file as an agent reads it, indented by two.
- `f.edit(old: string, next: string)`: Changes it as an agent does, by its text; it stays an object.
- `f.textAt(path: (string | number)[]): GuguText`: A `gugu.text` field as a text handle, to bind or edit. It follows the field; `gone` once the field is.
<!-- /table -->

- Two people change different keys: both stay. The same key: the last one wins.
- Assigning an object merges it: keys you saw and left out go, keys someone added meanwhile stay, also with `= {}`.
- So a collection is a map by id, sorted when drawn. In a list, two additions and a removal mix up whose index is whose.
- Your format will change: keep a version in the file, and bring old data along.

## Text typed together

A string is one value: the last one wins whole. A field made as `gugu.text('')` (in an agent's JSON `{ "$text": "" }`) keeps everyone's letters. It
reads as a string; assigning a string merges the letters. `gugu.bind.text(input, f.textAt(['cards', id, 'title']))` binds a box to it (`apps/data/text`).

<!-- table: calls text -->
- `gugu.text(initial?: string): { readonly $text: string }`: Text several people type in, as a value in a JSON file.
<!-- /table -->

## Who is here

For what lasts a moment: a cursor, who is typing, a frame of a game.

<!-- table: handle GuguPresence f.presence -->
- `f.presence.self: { userId: string; name: string; color: string; state: unknown }`: Me, as the server says: `userId` (`user:<uuid>`), `name`, `color`, and my `state`.
- `f.presence.others: { id: string; userId: string; name: string; color: string; state: unknown }[]`: Everyone else with the file open and in view, one row a person (the page they moved in last). Your own other pages (another window) are you, not here.
- `f.presence.set(state: unknown)`: Mine, shared at once and never saved; the latest arrives. `null`: none.
- `f.presence.onChange(handler: (others: GuguPresence['others']) => void): Off`: Someone came, went or moved.
<!-- /table -->

`self.userId` is who the person is: use it as the key of what is theirs. Never ask their name, and never lock a field: show who is in it.

A game in real time: each page moves its own player in its own presence and runs the rest itself. The file keeps what lasts: scores, who won. Draw
once a frame, reading presence there, and not in `presence.onChange` as well. No clock in the file, and no page that runs the game for the others: it closes, and the game stops.

## Secrets and a judge

Everyone in the chat can read every file of it, so scrambling hides nothing. A secret stays with whoever holds it: in memory, or `gugu.writeData`
(`apps/data/own`). A game that needs a judge (werewolf): an agent whose owner does not play, who whispers each player's secret to them and tells them to
whisper the answer.

## Common mistakes

- `structuredClone(f.data)` throws: `f.toJSON()`.
- Others' words through `innerHTML`. `textContent`, or `render` with `html`.
- Redrawing over a box someone types in. Keep drafts and bound boxes outside, as above.
- A change made by an index or a copy read before an `await`. Find it again by id.
- A whole frame's writes one by one. `f.transact(() => { … })`.
