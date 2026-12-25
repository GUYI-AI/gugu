# Product events

A few hand-written events tell where a new user stops, from the home page to the first reply.
`apps/desktop/shared/product-events.ts` is the whole outgoing contract. There is no autocapture, session replay, page
tracking or third-party SDK; the desktop main process posts to the capture API itself
(`apps/desktop/electron/product-events-host.ts`).

## When something is sent

All of these must hold; otherwise there is no listener and no request:

- `GUGU_PRODUCT_EVENTS_HOST` (an https origin that speaks PostHog's capture API) and `GUGU_PRODUCT_EVENTS_KEY` (that
  project's public `phc_` key) were both set for the build. They default to empty, so community, self-hosted and local
  builds send nothing. Another region or a self-hosted receiver is a different pair of values, not a code change.
- The build is a published desktop Beta or production build, not a headless server.
- The app is connected to the backend it was built for. One connected to a person's own server sends nothing.
- Someone is signed in and "Help improve Gugu" is on for that account. The choice is asked again before every event;
  turning it off also ends a request that is still on its way.

## What is sent

| Event | When | Properties |
| --- | --- | --- |
| `app_opened` | once per account per day in a run | none |
| `onboarding_step` | the first time each step happens to an account in a run | `step` |
| `engine_install` | every engine install on this computer, started in the app's window, that ended | `engine`, `result` (ok, failed, cancelled), `reason`, `duration_ms` |
| `agent_create` | every agent a person sent off from a composer: made with its folder ready, or that could not be | `engine`, `result` (ok, failed), `reason`, `duration_ms` |
| `agent_start_failed` | once, when such an agent could not start and had not been ready before, whether or not it started later | `reason` |
| `agent_first_turn` | the first turn of **every such agent**, when it ends | `result` (completed, failed, stopped), `reason`, `first_reply_ms`, `duration_ms` |

The steps are those of the home page an account without any agent sees:

| `step` | What happened |
| --- | --- |
| `home` | the three cards were drawn |
| `card_sales`, `card_homepage`, `card_vacuums` | that example was pressed |
| `card_project` | a project found on this computer was pressed; never which one |
| `typed` | words or a file of the person's own went into the box |
| `folder` | a send had no folder, so the folder menu opened |
| `send` | the first task was sent, by hand or by a card; an engine that is missing installs after this |

Every event also carries its time, a random id, the app version, operating system, channel and the SHA-256 of the
account id. `reason` is a category written in the code, never an error's own words. Conversation text, file names,
paths, emails and names have no field; anything not in the table is dropped. The receiver sees the connection's IP
address like any server; turn on "Discard client IP data" in the PostHog project so that it is not stored.

## Reading the numbers

- Count people, not events. What was told is remembered in memory only: starting the app again tells a step again, and a
  new account's first sign-in restarts the app.
- `agent_first_turn` is not "the account's first reply". For that, take a person's earliest one after `home`.
- Signing in is the first `app_opened`. Someone who leaves before signing in has no account and is not seen.
- Not told: the other members of an expert team, agents started from a phone or by another agent, and an engine the app
  installs by itself.
- Cancelling the install a new agent waits for tells two events: `engine_install` cancelled and `agent_create` failed with
  `engine-not-installed`.
- What takes a while belongs to the account it began under. If another account is signed in when it ends, it is not told.
- An agent that could not start is tried again by itself. `agent_start_failed` and then `agent_first_turn` is one that
  recovered; `agent_start_failed` alone is, for a chat session, where that person stopped.
- Signing out while an engine installs can leave one failed `engine_install` and `agent_create` for that person.
- Someone who quits leaves no event: the last step they reached is where they stopped.
- `agent_first_turn` covers chat sessions that run on this computer. Terminal sessions, agents on another machine and a
  first turn still running when the window reloads or the app closes report no result.
- An event is sent once. Offline, or with the receiver out of reach, it is lost.

## Never in anyone's way

Nothing waits for an event. A page hands it to the main process with a one-way message, and the request has a 5 second
limit. Creating an agent, sending a message, starting and quitting never await any of it. Keep it so: no `await`, no
file access and no reply to the page.

## Adding or changing a step

Report `{ event: 'onboarding_step', step }` where the step happens and add it to the table above. A step is a short name
written in the code; the receiver needs no change.

## Phones

Phones send nothing: they have no "Help improve Gugu" switch and no sender. Both are needed first, and the privacy policy
speaks of the desktop app only. Use the same step names there.
