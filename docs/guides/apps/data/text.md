# Text several people type in: boxes and editors

Read this for a text or markdown file edited on your page, or a `gugu.text` field of a JSON file (`apps/data/live`). Bind the box once: everyone's letters
stay, the caret stays on its letter, and an input method is not cut short. To show markdown: `apps/ui/markdown`.

## Example

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<textarea id="pad" rows="20" aria-label="Notes"></textarea>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const f = await gugu.files.open((await gugu.getContext()).file)
gugu.bind.text(document.querySelector('#pad'), f)
```

## Binding

<!-- table: calls bind.text bind.codemirror codemirror -->
- `gugu.bind.text(view: HTMLTextAreaElement | HTMLInputElement | { element: HTMLElement; read(): string; render(text: string, selection?: { anchor: number; head: number }): void; selection(): { anchor: number; head: number } | null }, file: GuguText): Off` (not in a program): A textarea, an input or a view you draw, kept equal to the text while several people type. The answer unbinds.
- `gugu.bind.codemirror(view: unknown, file: GuguText): Off` (not in a program): A CodeMirror view from `gugu.codemirror()`: the text, others' cursors, undo of your own typing only.
- `gugu.codemirror(): Json` (not in a program): The editor, once: `EditorView`, `basicSetup`, `minimalSetup`, `keymap`, `markdown`, `markdownLanguage`, `json`, and CodeMirror's modules whole.
<!-- /table -->

A read-only file makes a textarea read-only. What is typed into a view of your own is then taken back.

### CodeMirror

```js
const { EditorView, basicSetup, markdown } = await gugu.codemirror()
const view = new EditorView({ parent: document.body, extensions: [basicSetup, markdown()] })
gugu.bind.codemirror(view, f)
```

Only an `EditorView` from `gugu.codemirror()` can be bound: ship no CodeMirror. A picture pasted into it is uploaded beside the file. For your own plugin
use the modules it hands over, the same copies: `view` (`Decoration`, `ViewPlugin`…), `state`, `language`, `commands`, `search`, `autocomplete`, `lint`,
`langMarkdown`, `langJson`, `lezerCommon`, `lezerHighlight`, `lezerMarkdown`. To style by syntax: a `language.HighlightStyle` over
`lezerHighlight.tags`, given to `language.syntaxHighlighting`.

### A view you draw

A contenteditable, or markdown edited as it looks:

```js
gugu.bind.text({
  element: pad,                // where the person types
  read: () => toMarkdown(pad), // the whole text as it shows now
  render: (text, selection) => { // draw it, escaped, then put the caret
    pad.replaceChildren(...toNodes(text))
    if (selection) placeCaret(pad, selection)
  },
  selection: () => caretOffsets(pad), // { anchor, head } in the text, or null
}, f)
```

One rule: after `render` drew a text, `read` gives back exactly that text. `*x*` read as `_x_` rewrites other people's words; gugu notes it in your App's errors.

## The handle

A text file, and a field from `f.textAt(…)`. A file has also what `apps/data` lists.

<!-- table: handle GuguText f -->
- `f.text: string`: The whole text.
- `f.length: number`: Its length.
- `f.insert(index: number, text: string)`: Puts `text` in at `index`.
- `f.delete(index: number, length: number)`: Takes `length` letters out at `index`.
- `f.edit(old: string, next: string)`: Puts `next` in place of the one `old` there is. None: `content-changed`; several: `ambiguous`.
- `f.snapshot(): { text: string }`: The text as read now, to write back from with `applyFrom`.
- `f.applyFrom(snapshot: { text: string }, next: string)`: Lands only what changed from `snapshot` to `next`; what others typed since stays.
- `f.anchor(index: number, assoc?: -1 | 1): string`: A place that follows the letters; `assoc: -1` keeps to the letter before it.
- `f.resolve(anchor: string): number | null`: Where an anchor is now; `null` once the file was rebuilt.
<!-- /table -->

Changing it yourself: `f.edit` as an agent does, or `const read = f.snapshot()` when you read and `f.applyFrom(read, next)` when you write.

## Common mistakes

- Comparing your text with `f.text` at the end: by then it has others' letters, and your difference deletes them. Bind, or `snapshot` and `applyFrom`.
- A caret kept as a number. `f.anchor(index)`, later `f.resolve(anchor)`.
- A bound box drawn again with the rest of the page. Keep it outside what you redraw.
- No way to copy on a phone: give a selection a Copy button (`gugu.clipboard.writeText`).
