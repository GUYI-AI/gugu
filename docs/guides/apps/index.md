# Making a gugu App: start here

An App is something people open and use at once, in a chat's side panel or in a session: a vote, a board, a form, a small
game. Make one when several people have many things to act on together, instead of asking them one by one. It is installed
on your owner's computer; put into a chat, it is a card the others install from. A tool that is not in your list is in `catalog_list`.

## From a sentence to an installed App

1. `app_create { template: "group-json", id, name, files: { "app.js": … } }`: a page that opens the chat's `.<id>.json`
   file, shared live. You write `app.js`; the template writes the rest, offline and errors too.
2. `app_install { source_dir, chat_id, data }`: installs it, makes the data file and posts the card (`apps/publish/share`).
3. Open it and use it with `js`: its errors, what it shows, a picture (`apps/publish/check`). Fix, install and open it again until
   it works and looks right. Only then tell the person it is done.

Asked to change an App that is there: `apps/publish/fork`.

## The look

Every page has gugu's look before its first line, in light and dark: write plain HTML, and no colours or fonts of your
own, which are unreadable in the other theme. Before a page of your own, read `apps/ui`. People, agents, computers,
times, files and empty states have ready elements: `apps/ui/components`.

## Example

A vote. `app.js`:

```js
import { f, me, $, html, render } from '/_gugu/1/glue.js'

if (!f.data.votes) f.data.votes = {}
// Listen once, here: html`…` is markup only, with no onclick or @click.
$('#shared').addEventListener('click', (event) => {
  const pick = event.target.closest('[data-vote]')
  if (pick) f.data.votes[me] = pick.dataset.vote // a map by person, never a list by index
})
function draw() {
  const { question, options = [], votes = {} } = f.data
  render($('#shared'), html`<h2>${question}</h2><ul class="list">${options.map((option) => html`<li data-key="${option}">
    <button data-vote="${option}" aria-pressed="${votes[me] === option}">${option}</button>
    <small>${Object.values(votes).filter((vote) => vote === option).length}</small></li>`)}</ul>`)
}
f.onChange(draw)
draw()
```

Its data file, `friday.<id>.json`: `{ "question": "Lunch on Friday?", "options": ["Noodles", "Dumplings"] }`. `f.data`: `apps/data/live`.

## An App of your own files

A folder: `manifest.json` and its files. `app_create` writes it from `manifest` (without `id`, `name`, `version`) and `files` (path → text); `defaultLocale` is the person's language unless you say.

<!-- table: manifest - id name version apiVersion defaultLocale platforms entry background icon permissions contributes -->
- `id`: `[a-z0-9-]`, 2 to 64. Never changed once people have it.
- `name`: What people see.
- `version`: `x.y.z`.
- `apiVersion`: The API you wrote it for; app_create writes this gugu's when you leave it out. An older gugu is given your last version for its own.
- `defaultLocale`: The language the words here are in, as `zh-CN`.
- `platforms`: `desktop`, `phone` or both: where people open it. On a phone, programs and agents run on the computers.
- `entry`: The page a tab without its own `entry` shows.
- `background`: `{ "entry": "background.html" }`: one hidden page for the whole App, running while it is on.
- `icon`: A PNG in the folder. ❌ SVG.
- `permissions`: What you ask for.
- `contributes`: What you bring.
<!-- /table -->

- Scripts come from your bundle only: no CDN, no inline `<script>`, no `onclick=`, no `eval`. WebAssembly runs.
- No Node, no new windows, nothing of gugu's window or of other tabs. Network: `apps/publish`.
- A restart, an upgrade or a permission taken back loads the page again: keep real data in files (`apps/data`).

## `window.gugu`

`gugu` is there before your first script: never import it. Each page lists its calls as `gugu.readData(path: string): string | null`: what you give, what it answers, and then
what it needs. All are asynchronous. "Not on a phone", "a page only" and the like: elsewhere the member is not there (`typeof gugu.x`).
"API n": needs `apiVersion` n. `Off` is the function that stops it.

<!-- table: calls apiVersion reportError -->
- `gugu.apiVersion: number`: The API this gugu speaks.
- `gugu.reportError(message: string, options?: { level?: 'error' | 'hint' })`: Shown on your tab, and to an agent that works it. `level: 'hint'`: a note for the author only.
<!-- /table -->

## Every page

<!-- table: pages apps -->
- `apps/agents`: Tools and skills your App gives agents
- `apps/agents/binding`: One conversation the person chose for your App
- `apps/agents/follow`: Agents that follow a change
- `apps/agents/hand-over`: Handing something to a person or an agent
- `apps/agents/history`: What agents said
- `apps/agents/notify`: Banners from your App
- `apps/agents/see`: Seeing, starting and stopping agents
- `apps/computer`: The person's computers: pick one, call your program there
- `apps/computer/browser-page`: The task's browser page
- `apps/computer/everywhere`: Your App on the person's other computers
- `apps/computer/programs`: Programs: other languages, what a program may do, its life
- `apps/computer/screen`: A picture of something, and input into it
- `apps/computer/surfaces`: A small window floating on the screen
- `apps/data`: The chat's files: open one, live
- `apps/data/cloud`: Your App's own part of gugu's cloud
- `apps/data/credentials`: A website's API, as the person
- `apps/data/folder`: The folder: list, watch, search, make, move, delete
- `apps/data/live`: JSON several people change at once
- `apps/data/messages`: The chats people are in, and what was said
- `apps/data/own`: Your App's own folder: what is not shared
- `apps/data/rules`: A chat folder's rules
- `apps/data/text`: Text several people type in: boxes and editors
- `apps/data/transfer`: Files in and out: upload, download, forward, open elsewhere
- `apps/data/working-copy`: A session's working copy and mounted folders
- `apps/publish`: Permissions: what to ask for, and when the person is asked
- `apps/publish/check`: Checking your App: look at it, and use it
- `apps/publish/fork`: Changing an App someone else wrote: a fork
- `apps/publish/market`: Putting an App on the market
- `apps/publish/share`: Installing an App, and putting it into a chat
- `apps/ui`: The look and layout of an App page
- `apps/ui/components`: gugu's components: icons, people, times, files, empty states, pickers
- `apps/ui/markdown`: Markdown
- `apps/ui/menus`: Menus, dialogs, toasts, the clipboard and Back
- `apps/ui/settings`: Settings, the person's prompts, and Apps without a page
- `apps/ui/tab`: Tabs: title, badge, links, where the page is, the background page
- `apps/ui/widgets`: Cards in messages
<!-- /table -->

## Common mistakes

- `.catch(() => {})`. Any call can be refused: show why beside the control, or `gugu.reportError(error.message)`.
- `const gugu = window.gugu` at the top of a script: a SyntaxError, and nothing runs.
- Top-level `await` without `<script type="module">`.
