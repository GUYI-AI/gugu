# Handing something to a person or an agent

`gugu.dispatch` sends words from your page: "this card is yours", "please fix these". Read this before you write a list of people or a send button: gugu has both.

## Example

Hands a card to its owner, to whom the person picks, or to an agent they keep for it. In `manifest.json`:

```json
{ "permissions": { "capabilities": ["chat:read", "chat:relay", "agents:read:all-machines", "agents:control:all-machines"] } }
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<h3 id="title"></h3>
<div class="row">Owner <gugu-member-picker id="who"></gugu-member-picker></div>
<div class="row"><button class="primary" id="owner">Tell the owner</button><button id="other">Hand to…</button></div>
<div class="row"><gugu-agent-picker id="helper"></gugu-agent-picker><button id="ask">Ask this agent</button></div>
<p role="status" id="note"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const { chat, file } = await gugu.getContext()
const f = await gugu.files.open(file)
const card = f.data.cards.k1
const note = document.querySelector('#note')
document.querySelector('#title').textContent = card.title
const refs = [{ file: f.entry, at: { card: 'k1' }, label: card.title }] // a pill that opens the card
async function hand(options) {
  try {
    const answer = await gugu.dispatch(`Please look at "${card.title}".`, { refs, ...options })
    note.textContent = answer.cancelled ? '' : 'Sent'
  } catch (error) {
    note.textContent = error.code === 'not-found' ? 'They are no longer in this chat.' : error.message
  }
}
const who = document.querySelector('#who') // whose card it is
who.value = card.owner
who.addEventListener('change', () => { card.owner = who.value })
document.querySelector('#owner').addEventListener('click', () => hand({ to: { chat: chat.id, member: card.owner } }))
document.querySelector('#other').addEventListener('click', () => hand({})) // no `to`: gugu asks whom
const helper = document.querySelector('#helper') // the agent this page asks
document.querySelector('#ask').addEventListener('click', () => {
  if (helper.value) hand({ to: { agent: helper.value } })
  else note.textContent = 'Choose an agent first'
})
```

## The call

<!-- table: calls dispatch -->
- `gugu.dispatch(text: string, options?: { to?: Target; draft?: true; refs?: Ref[]; images?: Blob[]; attach?: { file: string }[]; visible?: true; offer?: ('chat' | 'agent-in-chat' | 'person-in-chat' | 'my-agent' | 'new-agent')[]; spawn?: Spawn; delivery?: 'queue' | 'defer'; key?: string; arrival?: string; preselect?: string }): { to: Target; id?: string; deferred?: boolean } | { cancelled: true }`: Hands words to someone: a member, an agent, a new agent, or a composer. No `to`: the person picks in gugu's sheet; `preselect` (85), one of their agents, is ticked there when the sheet lists it.
<!-- /table -->

### Without `to`

In a click or key, and with no permission: gugu's sheet shows the text, which the person may change, the pills, and whom. `offer` is what it lists:

- `agent-in-chat`, `person-in-chat`: of this chat. `my-agent`: the person's own. `new-agent`: one started for it. These four unless you say.
- `chat`: the chat's composer, for a draft.

`preselect` (API 85), `user:<uuid>` of one of the person's agents (the one that did the work before, say): the sheet ticks it and lists it first; the person may pick another. Without it, the agent of the session your page is in is ticked. One the sheet does not list (not the person's, gone, or no composer here for a draft) ticks nothing: the sheet opens as without it, and no other agent is ticked in its place. Refused where it cannot tick anyone: with `to`, with a draft of `refs` (no sheet opens), and when the sheet offers no `my-agent` (an `offer` without it, or a host without the person's agents).

### With `to`, sent at once

- `{ chat, member }`, `member` a `user:<uuid>`: a whisper, from whoever works the page. `visible: true`: the whole chat sees it. Needs `chat:relay`, 30 a minute in a chat.
- `{ agent }`: one of the person's agents, as if typed into its box. Needs `agents:control`.
- `{ new: true }`: starts an agent on the text, as `spawn` says (`apps/agents/see`). Answers `{ to: { agent } }`.

A program and the background page always say `to`. In a tool's call on a file an agent handed you, `{ chat, member }` whispers in that file's chat, as that agent. On a phone it reaches the agents of the computers.

### Into a composer

`draft: true`, in a click or key: the text waits there for the person to send. `to` is `{ chat }`, `{ agent }`, or `{ binding }` (`apps/agents/binding`, with `attach`); without it, the chat of the `refs`, or the person picks. `images`: up to 9 pictures as `Blob`s, for a chat.

### Pills

`refs`, up to 20: `{ file, at?, label? }`, files of one chat. `at` is the place, in your own words (`{ slide: 3 }`): the App the pill opens gets it as its `onLink` `query`. With `refs` the text may be empty.

### A line for the agent alone

`arrival` (API 90), with `to: { agent }`: what the agent should know about this message and the person need not read, such as how to answer it. One line, at most 200 characters. It is told beside the message, as your App's words under your App's name, in place of the line that says the person reads what the agent prints: say so yourself if they do.

### Almost never

`delivery`, for `{ agent }`: `queue` waits for its turn to end; `defer` waits until it next runs, and does not wake it. `key`, with one of them: takes the place of your message still waiting under that key. It is no guard against sending twice.

Refused: `not-found` (left the chat, yourself, gone), `rate-limited`, `denied`, `failed` (its computer cannot be reached).

## One of the person's agents, for your App

To ask which agent, without sending anything, as "play as this one":

<!-- table: calls pickAgent -->
- `gugu.pickAgent(ask: { title: string; subject: string; body: string; action: string; search: string; empty: string; preselect?: string; write?: { name: string; args: Json; agent: string } }): { agent: string; written?: unknown } | { cancelled: true }` (in a click or key; a page only; API 31): gugu's sheet of the person's own agents, by the computer each is on, in your words. `write`: the `cloud.write` their press does, with the agent's bare id as the argument `agent` names. `unavailable` on a page an agent works.
<!-- /table -->

You never see the others. The press is in gugu's sheet, not on your page, so what it should write in your cloud goes along as `write`.

For an agent your App keeps using (a setting: "who answers"), place `<gugu-agent-picker>` (`apps/ui/components`), as
the example does: it shows the chosen agent's face, name and computer, says when that computer is off, and opens the
same sheet. Set `value` to the `user:<uuid>` you saved (unset for none yet) and save it again on `change`.
The person may pick an agent on any of their computers, hence `:all-machines` in the example: to show it, and to tell it.

## A member of the chat, for your App

To ask which member, without sending anything (an owner, who is on duty), place `<gugu-member-picker>` (`apps/ui/components`),
as the example does. Set `value` to the `user:<uuid>` you saved and save it again on `change`.

## Common mistakes

- A list of members with a send button. Leave `to` out.
- The state in the text. Keep it in the file, and send a pill.
- A loop over everyone in the chat. Tell whom it concerns.
