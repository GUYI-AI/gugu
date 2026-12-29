# Your App's own folder: what is not shared

Read this for what belongs to one person on one computer: a save, a cache, a secret of a game. Nobody in the chat sees it. Shared things are files: `apps/data`.

## Example

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<button class="primary" id="play">Score: <output id="score"></output></button>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const state = JSON.parse((await gugu.readData('save.json')) ?? 'null') ?? { score: 0 } // null: the first time
const draw = () => { document.querySelector('#score').textContent = state.score }
document.querySelector('#play').addEventListener('click', async () => {
  state.score += 1
  draw()
  await gugu.writeData('save.json', JSON.stringify(state)).catch((error) => gugu.reportError(`Could not save: ${error.message}`))
})
draw()
```

## The calls

<!-- table: calls readData writeData listData -->
- `gugu.readData(path: string): string | null`: A file of your data folder; `null`: none. A program has it from API 84.
- `gugu.writeData(path: string, content: string)`: Writes one whole. A program has it from API 84.
- `gugu.listData(dir?: string): { path: string; kind: 'file' | 'directory' }[]`: What is in a folder of it. A program has it from API 84.
<!-- /table -->

- Each computer has its own folder: an App installed on another computer of the person's (`apps/publish/share`) starts with an empty one.
- Up to 8 MB a file; 1 MB in the tab of a session on another computer.
- Your program has the same folder as `GUGU_EXTENSION_DATA_DIR`. In the tab of a session on another computer, pages use the folder there, beside the program that runs there; the background
  page uses this computer's.
- Nothing tells of a change in it: let your program say so (`apps/agents/follow`).
- Uninstalling removes it on the computer where the person did; their other computers keep theirs. Switching the App off or upgrading keeps it.
- `localStorage` and IndexedDB work too, for this screen only: a width, an open section. There are no cookies on a phone.

## Common mistakes

- The chat's data here: the others never see it.
- Saving on every frame. Save when something is over.
