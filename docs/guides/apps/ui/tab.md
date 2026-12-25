# Tabs: title, badge, links, where the page is, the background page

Read this for what a page does with the tab it is in, for links into your App, and for a page that keeps running when none is open.

## Example

A list of cards: the tab counts the open ones, a link brings one card up. `main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<h2 id="where"></h2>
<ul class="list" id="cards"></ul>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const cards = [{ id: 'k1', title: 'Book the bus', done: false }, { id: 'k2', title: 'Pay the deposit', done: true }]
const { chat, workspace } = await gugu.getContext() // where the page is, before drawing
document.querySelector('#where').textContent = chat?.name ?? workspace?.name ?? 'All cards'

document.querySelector('#cards').replaceChildren(...cards.map((card) => {
  const row = document.createElement('li')
  row.id = card.id
  row.textContent = card.title
  const share = document.createElement('button')
  share.textContent = 'Copy link'
  share.addEventListener('click', async () => {
    await gugu.clipboard.writeText(await gugu.linkTo({ kind: 'app', query: { card: card.id } }))
  })
  row.append(share)
  return row
}))
// Also called for the link that opened this page.
gugu.onLink(({ query }) => {
  for (const row of document.querySelectorAll('#cards li')) row.toggleAttribute('aria-current', row.id === query.card)
})
await gugu.setTabBadge(cards.filter((card) => !card.done).length)
```

## In manifest.json

<!-- table: manifest contributes tabs -->
- `tabs`: 1 to 8 pages.
<!-- /table -->
<!-- table: manifest contributes.tabs name title entry icon perSession sideWidth -->
- `name`: `[a-z0-9-]`, up to 32. The tab's kind is `<App id>.<name>`.
- `title`: What people see, up to 48 characters.
- `entry`: Its page.
- `icon`: Its own PNG.
- `perSession`: `true`: one page in each session, never moved between them. Not with `opensFiles`.
- `sideWidth`: Its width beside a chat, 280 to 960 px; none: half.
<!-- /table -->

## Where the page is

A page belongs to one chat or one session for its whole life, and is kept alive there. The place fills the context; it gives no
permission. A chat's panel has `chat`, a session's tab `workspace` too, a file's page `file`; the dock and the background page have
none of them. A topic's `chat` is its group.

<!-- table: calls getContext onContextChanged -->
- `gugu.getContext(): Context`: Where the page is, who works it, and what it may do.
- `gugu.onContextChanged(handler: (context: Context) => void): Off` (not in a program): Theme, language, size, visibility or place changed.
<!-- /table -->
<!-- table: fields ExtensionHostContext -->
- `apiVersion: number`: The API this gugu speaks.
- `tabId?: string`: Which of your open tabs this is.
- `navigation?`: What `navigation.go` can do now.
- `modal?`: On a dialog's page: the `data` it was opened with.
- `surface?`: On a floating surface: its `id`, `data` and whether it is `decorative`.
- `chat?`: The chat the page is in. In a session's tab: the person's private chat with its agent.
- `workspace?`: The working copy the page is on: the session's, or a chat's mounted folder.
- `file?`: The file it was opened for, for good: `files.open(ctx.file)`.
- `widget?`: In a message card: its id, the message showing it, the one it was sent in, its `data` and who sent it.
- `device?`: The computer picked in `<gugu-device-picker>`; absent: this one.
- `operator?`: Who works the page: `{ kind: 'person', guguNumber }` (`null`: none, or unread) or `{ kind: 'agent', id }`.
- `locale: string`: The language the person reads, as `zh-CN`.
- `themeMode: 'light' | 'dark'`: Your styles follow it by themselves.
- `capabilities`: What you may do now, with what was taken back gone.
- `layout?`: How the page shows now.
<!-- /table -->

`chat`:
<!-- table: fields ExtensionChat -->
- `id: string`: What every `{ chat }` takes.
- `name: string`: A private chat's is the other one's.
- `kind: 'group' | 'topic' | 'dm'`: A private chat is `dm`.
- `groupId: string | null`: A topic's group, a group itself; `null`: private.
- `folders?`: The folders the person mounted on it; needs `files:*`.
<!-- /table -->

`chat.folders`, each:
<!-- table: fields ExtensionChatFolder -->
- `workspace: string`: The place: `files.list({ workspace })`.
- `path: string`: On its machine.
- `machine: string`: Its name.
- `online: boolean`: Whether that machine is.
- `thisMachine?: boolean`: Elsewhere, files are only read.
- `liveChanges?: boolean`: False: its changes are not heard until that machine's gugu is updated.
<!-- /table -->

`workspace`:
<!-- table: fields ExtensionWorkspace -->
- `id: string`: The place: `{ workspace: id }`.
- `sessionId?: string`: Its session; absent: a mounted folder.
- `agentId?: string`: Its agent, `user:<uuid>`.
- `chatId?: string`: The chat the session was created in.
- `taskHome?: true`: The folder sessions without one of their own share.
- `root?: string`: Its absolute path, with `files:*`, when it is on this computer.
- `deviceId?: string`: The other computer it is on; absent: this one.
- `deviceLabel?: string`: That computer's name.
- `thisMachine?: false`: `false`: a mounted folder on another computer, only read.
<!-- /table -->

`layout`:
<!-- table: fields ExtensionLayoutState -->
- `visible: boolean`: On screen now.
- `fullscreen: boolean`: The window is.
- `width: number`: In CSS px.
- `height: number`: In CSS px.
<!-- /table -->

## The tab and links

<!-- table: calls setTabTitle setTabBadge setTabDirty openBrowserTab linkTo openLink onLink -->
- `gugu.setTabTitle(title: string)` (a page only): The tab's title, up to 48 characters; a file's tab shows it on hover.
- `gugu.setTabBadge(badge: number | string | null)` (a page only): A count (99+ at most; 0 or less: none), a string (a dot) or `null`.
- `gugu.setTabDirty(tabId: string, dirty: boolean)` (a page only): Your tab holds unsaved edits: a dot, kept open, asked before closing.
- `gugu.openBrowserTab(url: string, options?: { external?: boolean })`: A web page in a tab; `external`, on a phone, or outside a chat or session: the system's browser.
- `gugu.linkTo(target?: { kind: 'chat'; chat: string; message?: string; external?: true } | { kind: 'file'; file: Entry | string; at?: Record<string, unknown>; external?: true } | { kind: 'session'; session: string } | { kind: 'app'; app?: string; tab?: string; path?: string; query?: Record<string, string>; chat?: string; session?: string }): string`: A link to a chat, a message, a file, a session or an App.
- `gugu.openLink(url: string)` (in a click or key; a page only): Opens such a link.
- `gugu.onLink(handler: (link: { tab: string; path: string; query: Record<string, string>; file: string | null }) => void): Off` (not in a program): A link into your App, or a pill to your file, was clicked; also the one that opened this page. `file`: an id, or a path in a working copy.
<!-- /table -->

A chat or file link works in every build of gugu. App and session links, and `external: true` (for a mail or a browser), carry this
build's scheme: never spell one yourself. An App link's defaults: your App, its first tab; at most one of `chat` and `session`.

## The background page

`background` in `manifest.json` (`apps`) is one hidden page for the App, running while it is on: the one place for a clock or
a watch that goes on with every tab closed. It has no tab, no clicks and no place.

<!-- table: calls sendToBackground onBackgroundMessage broadcastToViews onViewMessage -->
- `gugu.sendToBackground(message: unknown)` (a computer's page only): To your background page; rejects when you have none.
- `gugu.onBackgroundMessage(handler: (message: unknown) => void): Off` (a computer's page only): What the background page broadcast.
- `gugu.broadcastToViews(message: unknown): { delivered: number }` (the background page only): To all your live pages; `0` is normal.
- `gugu.onViewMessage(handler: (message: unknown, from: ExtensionPageFrom) => void): Off` (the background page only): A page's `sendToBackground`; `from` is its context, stamped by gugu.
<!-- /table -->

## Common mistakes

- Asking the person which chat. `getContext().chat` says it; who is in it: `apps/data/messages`.
- `gugu.setTabBadge` on every change of the data. Badge what waits for this person.
