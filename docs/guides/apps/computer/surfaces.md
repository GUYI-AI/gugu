# A small window floating on the screen

For a program that works in another window, to say so there: a Stop button, a frame around what it uses. Desktop, with `agents:tools`. A dialog of your page: `gugu.modal` (`apps/ui/menus`).

## Example

A Stop button over a window. `tools.js`:

```js
import { work } from './work.js' // yours: the job itself

export const fill_form = {
  description: 'Fill the form in the front window.',
  inputSchema: { type: 'object', properties: {} },
  async run(_args, { signal }) {
    const stop = new AbortController()
    const { workArea } = await gugu.surfaces.screen({ bounds: { x: 0, y: 0, width: 1, height: 1 } })
    const surface = await gugu.surfaces.open({
      entry: 'stop.html', data: { label: 'Filling the form' },
      bounds: { x: workArea.x + workArea.width - 260, y: workArea.y + 20, width: 240, height: 64 },
    })
    surface.onEvent((event) => { if (event.type === 'message' && event.message === 'stop') stop.abort() })
    try {
      return await work(AbortSignal.any([signal, stop.signal]))
    } finally {
      await surface.close()
    }
  },
}
```

`stop.html`:

```html
<!doctype html>
<meta charset="utf-8">
<div class="row"><span id="label"></span><button class="danger" id="stop">Stop</button></div>
<script type="module" src="stop.js"></script>
```

`stop.js`:

```js
const draw = ({ surface }) => { document.querySelector('#label').textContent = surface.data.label }
draw(await gugu.getContext())
gugu.onContextChanged(draw) // after update({ data })
document.querySelector('#stop').addEventListener('click', () => gugu.surfaces.post('stop'))
```

## The calls

<!-- table: calls surfaces.open surfaces.screen surfaces.post -->
- `gugu.surfaces.open(options: { entry: string; bounds: AppSurfaceBounds; data?: unknown; visible?: boolean; decorative?: boolean; relativeTo?: { windowId: string } | null }): GuguSurface` (needs `agents:tools`; a program only; API 36): A page of your bundle floating at `bounds`.
- `gugu.surfaces.screen(options: { bounds: AppSurfaceBounds; space?: 'screen-dip' | 'windows-screen-pixels' }): AppSurfaceScreen` (needs `agents:tools`; a program only; API 36): The screen holding a box, in DIP. `windows-screen-pixels` works on Windows only.
- `gugu.surfaces.post(message: unknown)` (needs `agents:tools`; a computer's page only; API 36): From the surface's page to the program that opened it.
<!-- /table -->
<!-- table: handle GuguSurface surface -->
- `surface.id: string`: Its id.
- `surface.shown: false`: `false`: opening answers before anything shows.
- `surface.update(update: AppSurfaceUpdate)`: Moves it, shows or hides it, or hands it new `data`.
- `surface.onEvent(handler: (event: AppSurfaceEvent) => void): Off`: It showed or hid, its page posted, or it closed.
- `surface.close()`: Takes it away.
<!-- /table -->

- `bounds` are in the screen's points (DIP). `screen` answers `{ bounds, workArea, scaleFactor }`.
- `visible: false` prepares it unseen; `update({ visible: true })` shows it.
- `relativeTo: { windowId }` keeps it just above that window, not above the rest. `null` ends that.
- Events: `{ type: 'display', shown, reason? }`, `{ type: 'message', message }`, `{ type: 'closed', reason }`.
- It takes no focus and is not in screen captures. The end of a call leaves it; a cancelled call, a permission taken back, the program's end or the task's archiving closes it.

## Only to look at

`decorative: true` makes a layer that every click goes through: a frame, a pointer. It cannot be changed later, and its page cannot post, open a dialog or take a click. A button is a second, small surface. Where gugu cannot let clicks through, it is not shown.

To follow the task's browser page: `lease.presentation()` (`apps/computer/browser-page`).

## Common mistakes

- Waiting for it to show before working. It may never show, and that allows or forbids nothing.
- No `close` when the work failed. Use `finally`.
