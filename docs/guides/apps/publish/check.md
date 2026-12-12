# Checking your App: look at it, and use it

"Installed" is not "works". After every install, open the App where people will open it, and use it as they would, with `js`.

## Example

On its data file. Open it with `session_open_in_tab`:

```json
{ "url": "gugu-file://3f1c2a9e-5b7d-4c1e-9a52-0d6f8b7e4a11" }
```

Then, in `js` (its guide comes with the first `cua.getState()`):

```js
const { tabs } = await cua.getState()
const vote = await cua.getTab(tabs.find((tab) => tab.kind === 'app' && tab.title === 'Lunch vote').link)
console.log(await vote.getLogs())
console.log(await vote.getAXState())
```

With the numbers read, `click` and `setValue`, read again, and look: `nodeRepl.emitImage(await vote.getScreenshot())`.

## What to open

- A chat's file it opens: the file's link, as above. It opens in that chat, for your owner to see too.
- A file of your working copy: `session_open_in_tab { path }`.
- A page of its own: `session_open_in_tab { app_tab }`, the `tab_kind` from `app_install`. Add `phone: true` for a phone's width.
- A card: `html_preview { card: { app, view, data } }` draws it with your `data`, 420 wide, or at `width`; `appearance` is `light` or `dark`. It sends
  and writes nothing. Look at it before `widget_send`.

## What to read

- `getLogs()`: what the page reported since it loaded, its uncaught errors too, then its console. A `hint` is advice.
- `getAXState()`: what the person sees. If it says something is missing, that is still a bug.
- `getScreenshot()`: cut off, crowded, unreadable, colours of your own instead of gugu's.
- `app_install` answers `diagnostics`: a program that does not start, a call that does not exist here.

Fix, install, open and use it again, until it works and looks right.

It is the person's own page: what you press there is real, and done in their name. Votes you try are theirs: take them back, or try on a file of your own.

A control needs a name to be found, by you and by a person who cannot see it:

- an icon alone has an `aria-label`;
- a control you draw has `role="button"`, an `aria-label` and `tabindex="0"`.

An App that has only settings (`apps/ui/settings`): open it with its `tab_kind`, and look at its settings and whether its program runs.

## Common mistakes

- Only the picture looked at: an empty list looks fine. Do what the App is for.
- A person told it is done after `app_install`.
