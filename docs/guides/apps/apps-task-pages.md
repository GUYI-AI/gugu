# A task's browser page, and floating surfaces

Needs `agents:tools`

API 36 shared task resources (desktop, `agents:tools`):
- Program: `showTaskPages()` opens this App's declared perSession tabs beside its calling task, preserving the person's current tab.
  No task argument; needs a live task call. Returns tab kinds. Your App chooses first-use/retry policy; the host never reopens on its own.
- Custom stdio MCP adapters enter `gugu.withCall(request.params._meta, () => work())` in their tool handler;
  tools modules already enter it. Main checks the random call ID against this program's live calls, never tool arguments.
  Tools modules also receive `call.agentName` / `call.taskTitle` (same task name) and `call.callId`.
- Program: `gugu.pages.acquire({ url? })` returns `{ id, title, url, send, onMessage, onClose, close }`. `gugu.pages.acquire({ tab })` (API 79) lends that browser tab of the calling task instead — `tab` is a `tab_id` from `session_list_tabs` — or fails when the task has no such browser tab; `url` and `tab` do not go together.
  Main selects the calling task's real page, never an App-supplied contents ID or partition. Adapt your own driver with
  `lease.send(method, params?, cdpSessionId?)`, `lease.onMessage(fn)` and `lease.onClose(fn)` (both return unsubscribe).
  Commands need a live call of that task. Protocol methods, navigation and child sessions remain host-restricted.
  Local file inputs (DOM.setFileInputFiles) are unavailable.
  Call cancellation ends its acquisition/commands, not the shared connection or other calls.
  `lease.close()` releases this lease's held keys/buttons and control, not the person's page or login.
  `lease.close({ page: true })` (API 78), inside a call of the task, also closes that page's tab — the agent closing its page.
  Task stop closes its old leases. A host without a desktop says unavailable.
- Protocol events carry no tool-call authority. `lease.maintain(method, params?, cdpSessionId?)` is App/program/task-owned initialization:
  Page.enable/getFrameTree, Log/Runtime/Network.enable, Runtime.runIfWaitingForDebugger, lifecycle enabled:true,
  empty-source named worlds (frame checked natively), fixed autoAttach/waitForDebuggerOnStart/flatten:true, screen media preferences, known-child detach.
  Main checks exact parameters; input/navigation/scripts/files/browser-wide commands are refused. Task stop, revocation or exit ends maintenance.
  Route it separately from live-call send; never borrow another call.
- Task page: `await gugu.pages.mount(element, id, {error?})` returns `{ close }`; mount only a lease of this App/task.
  Main clips its native page to the host-measured App viewport; native clicks go to the real page. Failed layout reports error and unmounts.
- Program: `await gugu.surfaces.open({ entry, bounds:{x,y,width,height}, data?, visible?, relativeTo? })` returns
  `{ id, shown:false, update, close, onEvent }` immediately, before native loading/display. `entry` is a bundle HTML file;
  bounds are screen DIP. `surface.update({ bounds?, data?, visible?, relativeTo? })`, `surface.close()`, `surface.onEvent(fn)` returns unsubscribe.
  Use `visible:false` to prepare a hidden handle; show it later. `relativeTo:{windowId:string}` places it directly
  above that native window, not permanently above unrelated Apps; null removes the relation.
  `gugu.surfaces.screen({bounds,space:'screen-dip'|'windows-screen-pixels'})` returns DIP `{bounds,workArea,scaleFactor}`.
  Windows pixel conversion uses native screenToDipRect; other hosts reject that pixel space. The App selects its window and placement.
  Events: `{id,type:'display',shown,reason?}`, `{id,type:'message',message}`, `{id,type:'closed',reason}`.
  Display failure is informational, never permission to reject, delay or authorize an action.
- Surface HTML uses its ordinary sandbox/grants; `getContext().surface` has `{id,data}`, refreshed with
  `onContextChanged`. Its buttons call `gugu.surfaces.post(message)` to its owning program.
  App: content, targets and Stop/Continue. Host: non-activation, capture protection and teardown. Decorations: `apps-surface-decoration`.
  An owned display can update outside a tool call. Normal tool completion does not cancel loading; actual interruption does.
  Revocation, program exit or task archive closes it. Late native results are released.
