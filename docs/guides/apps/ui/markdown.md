# Markdown

Use gugu's renderer for any text written in markdown: a file, a message, a README. It has the look and the links of the rest of gugu:
math, tables, task lists, footnotes, coloured code, mermaid. Ship no markdown library. To edit the source: `apps/data/text`.

## Example

Opens a `.md` file and follows its changes. `main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<article id="page"></article>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const { file } = await gugu.getContext()
const f = await gugu.files.open(file)
const md = await gugu.markdown()
const draw = () => md.render(document.querySelector('#page'), f.text, { density: 'comfortable', frontmatter: true, file: f.entry })
f.onChange(draw)
draw()
```

## The renderer

<!-- table: calls markdown -->
- `gugu.markdown(): { render(element: HTMLElement, text: string, options?: { density?: 'compact' | 'comfortable'; frontmatter?: boolean; sourceLines?: boolean; trust?: 'chat' | 'document'; file?: Entry }): unknown }` (not in a program): gugu's markdown: `render(element, text, options?)`.
<!-- /table -->

`render` replaces what the element held; call it again when the text changes. Its options:

- `density`: `compact` (a chat's rhythm, unless you say) or `comfortable` (a document).
- `frontmatter: true`: a leading `---` YAML block is shown as code, not read as text.
- `sourceLines: true`: each block carries the lines it was written on, `data-line="3-5"`.
- `trust`: `chat` (unless you say): raw HTML stays text. `document`: only for text your App wrote.
- `file`: the entry the text is from; its relative links and pictures are found beside it.

Links: `#…` stays on the page, the web opens in a tab (⌘ or Ctrl: the system's browser), gugu's own open what they name, a relative file
opens in its App (needs `files:read`). Pictures: the chat's own files are drawn; one from the web stays a link. What cannot be drawn or opened goes to `gugu.reportError`.

## Common mistakes

- `innerHTML` with others' words. `render` is safe for them.
- `gugu.codemirror()`'s `markdown` is the editor's language; it draws nothing.
