# The look and layout of an App page

Read this before you write a page. Every App page has gugu's look before its first line: write plain semantic HTML and
it is styled, in light and dark, with a mouse and by touch. A picture of every piece, captioned with its markup: `guide_read` this
topic with `picture: true`, and show the answer as an image, never as text.

More of the interface:

<!-- table: pages ui -->
- `apps/ui/components`: gugu's components: icons, people, times, files, empty states, pickers
- `apps/ui/markdown`: Markdown
- `apps/ui/menus`: Menus, dialogs, toasts, the clipboard and Back
- `apps/ui/settings`: Settings, the person's prompts, and Apps without a page
- `apps/ui/tab`: Tabs: title, badge, links, where the page is, the background page
- `apps/ui/widgets`: Cards in messages
<!-- /table -->

## Example

A sign-up list. `main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<h2>Saturday hike</h2>
<form id="join" class="row">
  <input name="bring" placeholder="What you bring" aria-label="What you bring" required>
  <button class="primary">Join</button>
</form>
<ul class="list" id="people"></ul>
<p class="muted" id="count" role="status"></p>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const coming = []
function draw() {
  document.querySelector('#people').replaceChildren(...coming.map((bring) => {
    const row = document.createElement('li')
    const what = document.createElement('strong')
    what.textContent = bring // a person's words: textContent, never innerHTML
    row.append(what)
    return row
  }))
  document.querySelector('#count').textContent = `${coming.length} coming`
}
document.querySelector('#join').addEventListener('submit', (event) => {
  event.preventDefault()
  coming.push(event.target.elements.bring.value)
  event.target.reset()
  draw()
})
draw()
```

No line of CSS. Keeping the list, and sharing it with the chat: `apps/data/live`.

## Layout

- Design for the narrowest place first: a chat's side panel is 520 px wide, a phone 412. Widen with a media or container query.
- The page's edge is `body`'s margin. `body { margin: 0 }`: the page is yours edge to edge.
- Titles are a step smaller in a narrow panel, and controls are taller by touch, by themselves.

## What each piece of HTML draws

- `h1`–`h3` titles, `h5` a section label; `p`, `a`, `strong`, `small` (times, counts), `code`, `kbd`, `blockquote`, `hr`, `pre`.
- `button`, `button.primary` (the one main action), `button.danger`, `disabled`. An icon alone:
  `<button aria-label="Refresh"><gugu-icon name="refresh"></gugu-icon></button>`.
- `<label>Name <input></label>` (the label above it), `select`, `textarea`, `input[type=search]`; `aria-invalid="true"` marks a wrong one.
  A `select` is for a few fixed choices. Picking an agent, a computer or a member of a chat: `<gugu-agent-picker>`, `<gugu-device-picker>`, `<gugu-member-picker>` (`apps/ui/components`).
- `<label><input type="checkbox"> Anonymous</label>`, radios, a switch `<input type="checkbox" role="switch">`;
  `fieldset` + `legend` group them.
- `<ul class="list">` rows: `<li><gugu-avatar user="…"></gugu-avatar><div><strong>Title</strong><span>subtitle</span></div><gugu-time datetime="…"></gugu-time></li>`.
  A row in `.list` is clickable as a `button` / `a` / `label`, or with `tabindex`, `role="button"` or `role="option"`;
  `aria-selected="true"` marks the selected one. A plain `ul` / `ol` is a list in text.
- `table` (`thead`, a `tfoot` total), `details` + `summary`, `progress` (a vote's bar), `meter`.
- Tabs: `div[role="tablist"]` of `button[role="tab"]`, `aria-selected="true"` on the open one.
- `role="status"` a quiet note, `role="alert"` an error. A `<dialog>` (opened with its showModal) to confirm.
- `.card` a block, `.row` side by side (wraps), `.stack` a column, `.muted` secondary text. On text, `.danger` is the error colour.

## Drawing your own

A canvas, a board, an editor: write your own CSS and take every value from these tokens. They follow light and dark by
themselves. The look is all in `@layer gugu`, the lowest: your CSS wins without `!important`.

<!-- table: tokens -->
- `--em-background`, `--em-surface`: the page
- `--em-surface-input`: a search box
- `--em-background-1`: a card
- `--em-background-3`, `--em-background-muted`: a quiet fill: code, an open button
- `--em-foreground`, `--em-accent-11`: text
- `--em-foreground-muted`: secondary text
- `--em-foreground-passive`: the faintest text, and icons
- `--em-border`: a line
- `--em-border-1`: a stronger line
- `--em-accent-9`: the primary fill: ink, not a hue
- `--em-accent-contrast`: text on the primary fill
- `--em-foreground-destructive`: error text
- `--em-danger-solid`: a red fill under white text
- `--em-danger`: a red fill with nothing on it
- `--em-warn`: an amber fill with nothing on it
- `--em-color-white`: white, in both themes
- `--em-background-destructive`: behind error text
- `--em-foreground-success`: success text
- `--em-background-success`: behind success text
- `--em-foreground-warning`: warning text
- `--em-background-warning`: behind warning text
- `--em-foreground-info`: links, and what is running
- `--em-background-info`: behind info text
- `--em-syntax-keyword`, `--em-syntax-string`, `--em-syntax-number`, `--em-syntax-type`: code
- `--em-file-blue`, `--em-file-cyan`, `--em-file-green`, `--em-file-amber`, `--em-file-orange`, `--em-file-red`, `--em-file-pink`, `--em-file-purple`, `--em-file-brown`, `--em-file-ink`, `--em-file-mute`: a kind of file
- `--em-file-tile-wash`: how much of a file colour its tile takes
- `--em-hover`: laid over any surface: hovered
- `--em-press`: laid over any surface: pressed
- `--em-selected`: laid over any surface: selected
- `--em-focus-ring`: the keyboard focus ring
- `--em-shadow-lift`: the shadow of what floats
- `--em-shadow-dialog`: the shadow of a dialog
- `--em-font-*`: sans, mono, caption 12px (follows the phone’s system text size), body 14px (follows the phone’s system text size), title 16px (grows more gently with the phone’s system text size), heading 20px (grows more gently with the phone’s system text size), page 24px (grows more gently with the phone’s system text size)
- `--em-lh-*`: caption 18px (follows the phone’s system text size), body 20px (follows the phone’s system text size), title 24px (follows the phone’s system text size), heading 28px (grows more gently with the phone’s system text size), page 32px (grows more gently with the phone’s system text size)
- `--em-spacing-*`: xs 4px, sm 8px, md 12px, lg 16px, xl 20px, 2xl 24px
- `--em-radius-*`: document 6px, control 8px, surface 12px, xl 12px, dialog 16px, capsule 9999px
- `--em-control-h-*`: sm 28px, md 32px, lg 36px, touch 44px
- `--em-icon-*`: sm 16px, md 18px, lg 20px
- `--em-avatar-*`: xs 18px, sm 32px, md 40px, lg 64px
- `--em-row-*`: pad 8px, gap 10px
- `--em-ease`: cubic-bezier(0.2, 0.8, 0.2, 1)
- `--em-dur-*`: fast 150ms, med 200ms
<!-- /table -->

## Common mistakes

- Fonts, font sizes, colours or corner radii of your own: wrong in the other theme. Use the HTML above, or the tokens.
- An emoji, an initial or a coloured box as an icon or a face: use `<gugu-icon>` and `<gugu-avatar>` (`apps/ui/components`).
- A text colour used as a fill, or a fill as text: `--em-foreground-*` is for text only, `--em-danger` / `--em-warn` for fills with nothing on them.
- A button with only an icon and no `aria-label`: it is not drawn as an icon button, and no one can name it.
- Done without looking: open it and take a picture (`apps/publish/check`).
