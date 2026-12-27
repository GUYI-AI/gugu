# A picture of something, and input into it

For an App whose program drives what is not a web page of gugu's: a window, a phone, a remote desktop. The program publishes pictures; the person watches them on your page, and may take over. Desktop, with `agents:tools`. A web page: `apps/computer/browser-page`.

## Example

A device that takes pictures and clicks. `tools.js`:

```js
import { capture, tap } from './device.js' // yours: a base64 PNG with its size, and a click

const screens = new Map() // session → its picture
export const watch_device = {
  description: 'Show the device to the person.',
  inputSchema: { type: 'object', properties: {} },
  async run(_args, { session }) {
    const publish = async () => {
      const { width, height, data } = await capture()
      shown = await screen.publish({ width, height, mime: 'image/png', data })
    }
    let shown = 0
    const screen = await gugu.projection.create({
      refresh: publish,
      async input(event, { signal, frame }) {
        if (event.kind !== 'pointer' || event.action !== 'down') return { status: 'rejected', reason: 'Only clicks' }
        if (frame.sequence !== shown) return { status: 'rejected', reason: 'The picture changed' }
        signal.throwIfAborted()
        await tap(event.x, event.y)
        await publish()
      },
      async disconnect() {}, // this device holds no key or button
      async close() { screens.delete(session) },
    })
    screens.set(session, screen)
    await publish()
    return 'shown'
  },
}
export const current_screen = {
  description: 'The picture this task shows.',
  inputSchema: { type: 'object', properties: {} },
  _meta: { ui: { visibility: ['app'] } },
  run: (_args, { session }) => ({ id: screens.get(session)?.id ?? null }),
}
```

On the page of the task:

```js
const { content } = await gugu.callProgram('current_screen')
const { id } = JSON.parse(content[0].text)
const view = await gugu.projection.mount(document.querySelector('#screen'), id, {
  state: (state, reason) => { document.querySelector('#state').textContent = reason ?? state },
})
```

## The calls

<!-- table: calls projection.create projection.mount -->
- `gugu.projection.create(driver: GuguProjectionDriver): GuguProjectionSource` (needs `agents:tools`; a program only): In a task's call: a picture and input resource of that task.
- `gugu.projection.mount(element: HTMLElement, id: string, options?: { state?(state: string, reason?: string): void; error?(error: unknown): void; painted?(frame: { sequence: number; width: number; height: number } | null): void }): GuguProjectionView` (a computer's page only): Draws it in your element and takes input there.
<!-- /table -->

## What you give: the driver

<!-- table: handle GuguProjectionDriver driver -->
- `driver.input(input: ProjectionInput, context: { signal: AbortSignal; viewer: string; frame: { sequence: number; width: number; height: number } }): ProjectionInputOutcome | void`: One input, done or undone by the time it resolves.
- `driver.disconnect(viewer: string)`: Releases what that viewer held.
- `driver.refresh(): void | Promise<void>`: Publish a picture now.
- `driver.close(): void | Promise<void>`: Stop capturing and taking input.
<!-- /table -->

An input is `pointer` (`move`, `down`, `up`, with `x`, `y`, `button`), `wheel`, `key` (`down`, `up`) or `text` (`source`: `typing`, `ime` or `paste`), in the picture's coordinates. Moves and wheel turns on one picture come as one; everything else in order. `paste` says a paste happened here: put the text in, and refuse what your target cannot take.

- Compare `frame.sequence` with your latest: what was clicked may be gone, also at the same size.
- Nothing returned: it was done. `{ status: 'rejected', reason }`: nothing was done. `{ status: 'unknown', reason }`, or a throw: it may have been. No input is ever sent again by itself.
- One viewer drives at a time, others watch. `disconnect` comes before the next one drives. Finish, or clean up, before you answer; also on `signal`.

## What the program has

<!-- table: handle GuguProjectionSource source -->
- `source.id: string`: What `projection.mount` takes.
- `source.publish(frame: Omit<ProjectionFrame, 'sequence'>): number`: A picture: base64 PNG, JPEG or WebP; `width` and `height` are the input's coordinates. Answers its sequence.
- `source.present(presentation: ProjectionPresentation | null)` (API 58): The pointer, the target's name and what is being done, over the picture that shows; `null`: nothing.
- `source.close()`: Ends it.
<!-- /table -->

`present` shows the pointer and what is being done, over the picture. Publish with `target: { id, revision }`, then present `{ frame: { sequence, width, height, target }, targetLabel?, cursor?: { x, y, click? }, action?: { id, label, phase } }`, with the same numbers. `phase`: `running`, `done`, `failed`, `paused`;
`click` a new id for each click; labels up to 200 characters. `present(null)` before the target changes. It allows nothing. An older viewer shows the picture alone.

## What the page has

<!-- table: handle GuguProjectionView view -->
- `view.close()`: Takes the viewer away.
- `view.pendingText(): { id: number; text: string; state: 'not-sent' | 'unconfirmed'; reason?: string }[]`: Text the person typed that was not sent, or not confirmed.
- `view.discardPendingText(id: number)`: Lets one go.
<!-- /table -->

`state`: `connecting`, `live`, `input-paused`, `closed`. Input works from the first picture painted. When the focus leaves, your driver gets `disconnect` for that viewer and the picture goes on; a viewer that comes back has a new `viewer` name. `painted` tells which picture is on screen, or `null`: match anything you draw over it by its `sequence`. Before you close, offer `pendingText()` to the person.
A session on another computer uses the same call, over a direct connection.

Pictures go only this way: never through a tool's answer or a notification. The picture ends with the task, the permission or the program, not when nobody watches.

## Common mistakes

- Input done again after `unknown`. Show the picture, and let the person look.
