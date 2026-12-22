# Product events

A few hand-written events tell where a new user stops: setup, engines, creating an agent, the first task, and the app
being opened. `apps/desktop/shared/product-events.ts` is the whole outgoing contract. There is no autocapture, session
replay, page tracking or third-party SDK; the desktop main process posts to the capture API itself.

## When something is sent

All of these must hold; otherwise there is no file, listener, timer or request:

- `GUGU_PRODUCT_EVENTS_HOST` (an https origin that speaks PostHog's capture API) and `GUGU_PRODUCT_EVENTS_KEY` (that
  project's public `phc_` key) were both set for the build. They default to empty, so community, self-hosted and local
  builds send nothing. Another region or a self-hosted receiver is a different pair of values, not a code change.
- The build is a published desktop Beta or production build, not a headless server.
- Someone is signed in and "Help improve Gugu" is on for that account. The choice is asked again before every event is
  kept and before it is sent. Turning it off or another account signing in drops
  what is waiting.

## What is sent

| Event | Properties |
| --- | --- |
| `app_opened` | none; once per day while the app stays open, once per start and when "Help improve Gugu" is turned on |
| `onboarding_step` | `flow`, `step`, `action` (entered, completed, back, skipped), `duration_ms` |
| `engine_checked` | `engine`, `result` (usable, outdated, broken, missing) |
| `engine_install`, `engine_sign_in` | `engine`, `result` (ok, failed, cancelled), `reason`, `duration_ms` |
| `agent_create` | `engine`, `result` (ok, failed), `reason`, `duration_ms` |
| `agent_first_turn` | `result` (completed, failed, stopped), `reason`, `first_reply_ms`, `duration_ms` |

Every event also carries its time, a random id, the app version, operating system, channel and the SHA-256 of the
account id. `reason` is a category written in the code, never an error's own words. Conversation text, file names,
paths, emails and names have no field; anything not in the table is dropped when an event is kept and again when it is
read back from disk. The receiver sees the connection's IP address like any server; turn on "Discard client IP data" in
the PostHog project so that it is not stored.

## Never in anyone's way

Nothing waits for an event. A page hands it to the main process with a one-way message; the main process keeps it in
memory, writes the file behind the caller, and posts it 10 seconds later with a 5 second limit, one request at a time.
Creating an agent, sending a message, starting and quitting never await any of it. Keep it so: no `await`, no
synchronous file access and no reply to the page.

## Adding or changing a step

Call `useStepTracker(flow, step)` with whatever step is on screen. Steps are plain names: adding, removing or renaming
one needs no change here or at the receiver.

## Known limits

- `agent_first_turn` covers chat sessions that run on this computer. Terminal sessions, agents on another machine and a
  first task still running when the window reloads or the app closes report no result.
- There is no event for quitting: someone who left on a step has `entered` with nothing after it.
- Events wait on disk (200 at most, 7 days) and are sent again only with the next event, never in a retry loop.
