# App picture and input resources

Needs `agents:tools`

API 22 — scoped local previews and human input (desktop, `agents:tools`):

- In your Node program's task tool call, `gugu.projection.create(driver)` returns `{ id, publish, close }`.
  Main stamps the App and calling task; arguments cannot choose a different task, window, or webContents.
  `driver` supplies `driver.refresh()`, `driver.input(event, { viewer, frame, signal })`, `driver.disconnect(viewer)`, and `driver.close()`.
  Your App owns capture, target selection, permissions, and native input code. The host supplies transport and lifetime.
  `resource.publish({ width, height, mime, data })` takes a PNG/JPEG/WebP base64 picture, at most 512 KiB decoded;
  dimensions describe the source's input coordinates. It resolves with the runtime-assigned sequence.
  Keep that receipt mapped to the captured target. Before applying any input (including keys/text), check that
  `frame.sequence` still names the active target; reject target changes even when dimensions are unchanged.
  `input` receives normalized pointer/wheel coordinates, key down/up, or committed text (Chinese/clipboard once).
  Text carries `source: 'typing' | 'ime' | 'paste'`; `paste` names the local event, not proof of a remote clipboard
  or paste event. Your driver must distinguish plain text insertion from native paste and reject unsupported content.
  Finish or clean up native work before resolving it, including on `signal.abort`. A resolved void means applied;
  return `{ status: 'rejected', reason }` only if nothing was applied, or `{ status: 'unknown', reason }` when uncertain.
  A thrown error after dispatch is uncertain. No input is automatically replayed.
  `driver.disconnect(viewer)` releases that viewer's held keys/buttons before another viewer's input; `driver.close()` stops capture
  and input, and resolves after cleanup. Only one viewer drives at a time; others can still watch. App revocation,
  task archive/deletion or withdrawn App access closes resources. An active task keeps its resources even without viewers.
- In the same App's task page, `gugu.projection.mount(element, id, { state?, error?, painted? })` returns `{ close, pendingText, discardPendingText }`.
  It draws the picture and accepts input there, with no extra text form. State is `connecting`, `live`, `input-paused`, or `closed`;
  The `painted` callback gives the actually painted `{sequence,width,height}`, or null when invalidated; match App decorations by sequence.
  Input is disabled until a fresh picture paints. Disconnects discard queued input; reconnects require a new generation.
  For the local preview feed, only one unacknowledged picture and the newest pending picture are retained.
  Focus loss invalidates the old input generation and releases its held input before fresh input is admitted.
  Rejection drops that operation and leaves the viewer usable. Unknown outcomes require a fresh generation.
  `view.pendingText()` returns `{ id, text, state: 'not-sent' | 'unconfirmed', reason? }` records.
  Read them before disposal if keeping a draft; explicitly discard one with `view.discardPendingText(id)`.
  Move/wheel events coalesce within the same frame and generation; discrete operations remain ordered.
  Your App decides where to mount a mirror; original local Browser pages already receive native input.
  Pictures never travel through App-wide program notifications or replayable tool calls.
  This bitmap feed is local only. A page on another computer requires the shared media transport; there is no
  bitmap-over-network, tool-result, cloud-notification or relay fallback. API 36 connects a remote task page through
  the authenticated direct media transport, using the same mount() call and input outcomes. Only a fresh decoded frame
  enables input; a sent control packet is not proof of execution. Main retains every proof and control key.

Use `resource.close()` to release the source and `view.close()` to remove the mounted viewer.

App-owned pointer, target and operation display: `apps-picture-feedback`. The task's own browser page and floating
surfaces: `apps-task-pages`.
