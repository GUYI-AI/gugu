# chat-ui — Technical Architecture

`@gugu/session-chat-ui` is a framework-agnostic, high-performance chat transcript
renderer built on **SolidJS**. It is designed to render very long, continuously
streaming AI conversations (10k+ rows) at 60fps without layout thrash.

The renderer splits transcript items into [render units](#5-render-units).
A single message may yield several units. The virtualizer tracks heights by
unit index and the renderer preserves identity by unit ID.

1. **Measurement** supplies a height estimate and then the measured height.
   Text can use [pretext](#3-pretext--off-dom-text-measurement). HTML blocks
   use an offscreen DOM measurement.
2. **Virtualization** uses a [Fenwick tree](#4-the-fenwick-tree-virtualizer)
   for offsets and height updates.
3. **Rendering** mounts the selected units with a buffer around the viewport
   and places each unit at its computed offset.

The logarithmic cost of an offset lookup does not bound the cost of parsing,
measuring or rendering the contents of a changed message.

---

## Table of contents

- [1. High-level architecture](#1-high-level-architecture)
- [2. SolidJS — the reactive substrate](#2-solidjs--the-reactive-substrate)
- [3. pretext — off-DOM text measurement](#3-pretext--off-dom-text-measurement)
- [4. The Fenwick tree virtualizer](#4-the-fenwick-tree-virtualizer)
- [5. Render units](#5-render-units)
- [6. The data model & transcript store](#6-the-data-model--transcript-store)
- [7. End-to-end flow: a streaming token](#7-end-to-end-flow-a-streaming-token)
- [8. Scroll virtualization in motion](#8-scroll-virtualization-in-motion)
- [9. Caching strategy](#9-caching-strategy)
- [10. How the concepts interact](#10-how-the-concepts-interact)

---

## 1. High-level architecture

The package exposes three primitives modeled on the CodeMirror `EditorState`/`EditorView`
split (`src/index.tsx`). Everything else is internal.

```
ChatContext (global singleton, process-long)
  theme, Shiki highlighter, content-addressed caches, measureEpoch

ChatState (per conversation, survives view mounts)
  transcript (history + active turn), messageId parse caches

ChatView (per mount, DOM-scoped)
  Solid root, virtualizer, scroll, scheduler, composer slot
```

```mermaid
flowchart TD
  Host["Host app"]
  Host -->|"createChatContext()"| Ctx["ChatContext<br/>(theme, caches, measureEpoch)"]
  Host -->|"createChatState(ctx)"| State["ChatState<br/>(transcript + parse caches)"]
  Host -->|"createChatView(ctx, state, parent)"| View["ChatView<br/>(scroll, collapse, composerSlot)"]
  Host -->|"state.transcript.history.seed(items)"| State
  Ctx --> View
  State --> View

  subgraph Engine["ChatRoot (Solid root, owned by ChatView)"]
    Transcript["transcript signals"] --> Segment["SEGMENTERS"]
    Segment --> Units["committed + active units"]
    Units --> Virt["Virtualizer"]
    Scroll["scroll and resize"] --> Range["overscan range"]
    Virt --> Range
    Range --> Rows["UnitRow by stable ID"]
    Rows --> Measure["UnitDef.measure"]
    Measure -->|height and leading gap| Virt
    Rows --> Render["UnitDef.Render"]
    Render --> DOM["Positioned DOM"]
    Slot["Composer slot<br/>(sticky bottom)"] -->|ResizeObserver| PadBottom["padBottom signal"]
  end

  subgraph Support["Cross-cutting services"]
    Pretext["pretext<br/>(glyph measurement)"]
    Caches["ChatCaches<br/>(SharedCaches ∪ ParseCaches)"]
    Theme["ChatTheme<br/>(fonts + density)"]
  end

  Measure -.uses.-> Pretext
  Measure -.uses.-> Caches
  Measure -.reads.-> Theme
```

A unit definition owns both measurement and rendering. When its measured
height changes, the virtualizer updates offsets for the units below it.
See [HTML measurement](#markdown-text-the-shared-dialect-measured-in-the-dom)
for the browser layout path.

### State-view separation

`ChatState` outlives `ChatView`. A view can be disposed and re-created (e.g.
when a tab is shown/hidden) without losing the transcript. Block object identities
are stable across view cycles, so WeakMap measurement caches continue to hit on
re-mount.

Collapse state is owned by `ChatView` (it is view state, not model state). The
`view.saveState()` / `view.restoreState()` API snapshots and restores it across
re-mounts.

### Hardened scheduler

`ChatRoot` runs a three-phase measure cycle (`read → animate → write`) driven by
`requestAnimationFrame`. The scheduler is created eagerly (before any row
mounts) and includes a bounded converge check (halts after `MAX_CONVERGE`
consecutive write-requests to prevent infinite loops). A phase that throws
surfaces the error; `forceReconcile()` re-arms the loop on attach and model swap.

### Cache split

| Cache type | Owner | Key | Lifetime |
| --- | --- | --- | --- |
| `SharedCaches` | `ChatContext` | Content | Context lifetime |
| `ParseCaches` | `ChatState` | messageId | Conversation lifetime |

`SharedCaches` are safe to share across conversations because they are keyed by
content (a different conversation with the same code block reuses the highlight
result). `ParseCaches` are messageId-keyed and provide object-stable `Block`
identities so WeakMap measurement caches hit across streaming updates.

---

## 2. SolidJS — the reactive substrate

The renderer is built on Solid because Solid's **fine-grained reactivity** maps
perfectly onto "only re-run the computation whose specific input changed."

Unlike React's re-render-the-component-tree model, Solid components run **once**;
afterward, only the individual reactive computations (`createMemo`,
`createEffect`, JSX expressions) that read a changed signal re-execute.

### Primitives in use

| Primitive | Where | Purpose |
| --- | --- | --- |
| `createSignal` | `ChatRoot` (`scrollTop`, `viewHeight`, `totalHeight`, `containerWidth`) | Scalar reactive state driving the visible range. |
| `createStore` | `state/transcript.ts` | Fine-grained nested reactivity: mutating one item's `text` only notifies readers of that path. |
| `createMemo` | `ChatRoot` and `UnitRow` | Derive the active unit and visible IDs |
| `createEffect` | `UnitRow` and `ChatRoot` | Synchronize measurements and viewport state |
| `createContext` / `useContext` | `ThemeContext`, `CachesContext`, `CommandsContext` | Dependency injection without prop drilling. |
| `createRoot` | `createChatState`, `createChatContext` | Owner-scoped reactive roots; `dispose()` cleans up all signals and effects. |
| `mapArray` | `OrderedRows` in `ChatRoot` | Preserve mounted rows by unit ID |

### The "Lane A / Lane B" state split

A core discipline (documented in `src/core/define.ts`) divides state into two lanes:

- **Lane A — layout-affecting state.** Width, collapse state, the expanded
  message ID and font measurement epoch can all affect height. See
  [the measurement context](src/components/engine/UnitRow.tsx) for the inputs
  available to each unit.
- **Lane B — presentational/ephemeral state.** Copy-button "copied" flags, hover,
  shimmer, timer ticks — these live as local signals inside `Render` components
  and **never** enter measurement.

This separation is what guarantees that a hover or a copy-click can never
invalidate a height and cause a scroll jump.

```mermaid
flowchart LR
  subgraph LaneA["Lane A — affects height"]
    W[width] --> Measure
    TV[measureEpoch] --> Measure
    EX["collapse state and expandedId"] --> Measure
    Measure["measure() / estimate()"] --> Fingerprint["memo fingerprint"]
    Fingerprint --> Virt["virt.setSize"]
  end
  subgraph LaneB["Lane B — never affects height"]
    Hover[hover] --> Render
    Copied[copied] --> Render
    Tick[timer tick] --> Render
    Render["Render component (local signals)"]
  end
```

---

## 3. pretext — off-DOM text measurement

**The problem:** to virtualize, you must know each row's height _before_ you
render it. For text, height depends on line-wrapping, which depends on glyph
widths — normally only the browser knows these, and only after layout.

**The solution:** `@chenglou/pretext` measures glyph widths and computes
line-breaking entirely off-DOM (via `OffscreenCanvas` text metrics), so the
engine can compute exact heights for tool output, diffs and code in pure JS.
Markdown text is the exception — see below.

### The measurement contract

The rendered DOM must reproduce the measurement _exactly_. This is enforced by:

- **Font shorthands** in `FontConfig` (`src/core/config.ts`) that exactly
  match the CSS `font` applied to each measured variant (body/code/…).
- **Browser contract tests** (`*.contract.test.tsx`) mount the real component
  and compare measured and rendered heights. For a fixed-height frame, inspect
  the content inside the frame as well. Otherwise the test can pass while the
  contents overflow.

### Markdown text: the shared dialect, measured in the DOM

```mermaid
flowchart LR
  MD["markdown string"] -->|"shared dialect parse<br/>+ mention transform"| Tree["mdast"]
  Tree -->|"treeToBlocks"| Blocks["Block[]<br/>html · code · math · mermaid"]
  Blocks -->|"html: sanitized markup"| Measure["measureHtml()<br/>offscreen, same classes + font"]
  Measure -->|"height + natural width"| Laid["HtmlLeafLayout"]
```

Text of every kind (paragraphs, headings, lists, quotes, tables, inline math)
is one `html` block: the grammar, sanitizing and `.gg-md` typography are the
ones every React markdown surface uses (`@gugu/session-shared/markdown/dialect`).
Its height is not predicted — the markup is laid out offscreen with the chat
theme's body font and the row width, and that box is read
(`src/components/rows/markdown/html/layout.ts`). The painted element carries
the same classes and inline font, so the measured and painted boxes are one
measurement. The natural width (widest line) feeds the user-bubble hug.

What the paint adds never moves a box: mention icons fill a slot the
measurement reserved, the streaming fade is opacity only, and nested code is
coloured in place.

---

## 4. The Fenwick tree virtualizer

`src/core/virtualizer.ts` is the heart of scroll performance. It maintains every
row's pixel height in a **Fenwick tree** (Binary Indexed Tree) so the operations
the scroll loop needs are all `O(log n)`:

| Operation | Meaning | Complexity |
| --- | --- | --- |
| `setSize(i, h)` | a row was measured; update its height | `O(log n)` |
| `top(i)` | prefix sum — pixel offset of row `i` | `O(log n)` |
| `total()` | total canvas height | `O(1)` (running sum) |
| `findIndex(offset)` | binary-lift: which row is at pixel `offset` | `O(log n)` |
| `range(scrollTop, viewH)` | inclusive visible `{start, end}` | `O(log n)` |

### Why a Fenwick tree?

A naive virtualizer recomputes cumulative offsets in `O(n)` whenever any row's
height changes — catastrophic when a streaming row's height changes every token.
The BIT makes both the update (`setSize`) and the reverse lookup (`findIndex` via
**binary lifting** over the tree) logarithmic.

```mermaid
flowchart TD
  subgraph BIT["Fenwick tree (1-indexed)"]
    direction TB
    Sizes["sizes[]: per-row truth (Float64Array)"]
    Tree["bit[]: range partial sums"]
    Total["totalSize: running O(1) sum"]
  end

  setSize["setSize(i, h)"] -->|"delta = h - old"| Tree
  setSize --> Total
  top["top(i)"] -->|"prefix sum [0,i)"| Tree
  findIndex["findIndex(offset)"] -->|"binary lift"| Tree
  Total --> total["total()"]
```

### Growth strategy

Streaming appends one message per turn, so `setCount` is tuned for the
append-at-tail case: growing keeps existing BIT entries valid and builds only the
new high-index nodes from their children — `O(log n)` per appended row.
An older history page is not a virtualizer operation: it rebuilds the committed
tier, which reseeds the virtualizer by row identity (measured heights are kept)
in one `O(n)` pass and moves the scroll offset with the reader's row. That is
acceptable for user-paced "load older" actions.

### Scroll-anchor correction

`setSize` returns the signed pixel delta `(newH - oldH)`. When a row _above_ the
viewport changes height (e.g. a collapsed thinking row expands off-screen, or an
estimated row settles to its real height), `ChatRoot.onHeightChanged` adds that
delta to `scrollTop` so the content the user is looking at doesn't jump.

---

## 5. Render units

[Unit definitions](src/core/units.ts) separate the item's meaning from the
individual rows the user sees. A short item can occupy one row. Longer items
can yield several independently measured rows. This keeps scrolling and
mounting costs tied to the visible part of a large item.

### From a transcript item to a visible unit

[Two registries](src/components/engine/unit-registry.ts) answer different questions.

| Lookup | Key | Result |
| ---| ---| ---|
| `SEGMENTERS` | transcript item kind | A segmenter that chooses the units to display |
| `UNIT_REGISTRY` | unit kind | The definition that estimates, measures and renders that unit |

The [flattening code](src/state/flatten.ts) combines committed and active
turns into a single indexed view. It preserves stable unit IDs across changes.
The segmenter can group several units from the same item. An empty group
contributes no rows.

### Measuring a unit

1. Seed the virtualizer with estimated heights. Estimates allow the user to
   scroll before every unit has been measured.
2. On mount, [UnitRow](src/components/engine/UnitRow.tsx) resolves the unit's
   definition. The definition's `measure` returns a **number** for content height.
   Individual blocks may use richer layout data internally.
3. Reserve the height once. `unitReservedHeight` includes the leading gap
   computed during flattening. Adjacent units share one seam and the lower
   unit owns that gap.
4. Render through the unit's `Render` component using the same inputs.
   When the height changes, the row and the
   [tween registry](src/components/engine/tween-registry.ts) coordinate
   updates to the virtualizer. A collapse can have a new target height while
   the visible height is still changing.

For an example, [message.def.tsx](src/components/rows/message/message.def.tsx)
pairs the message's measurement with its rendering. Compare its use of message
content and theme variables on both paths before changing padding or text size.

---

## 6. The data model & transcript store

`src/state/transcript.ts` is a Solid `createStore` with a **two-tier** structure:

- `committed: readonly ChatItem[]` — finalized rows; never mutated.
- `activeTurn: ChatItem[] | null` — the in-flight turn; accumulates streaming
  deltas.

Writes go through a single `dispatch(event)` reducer. Events are deltas
(`message_chunk`, `thinking_chunk`, `diff_update`, …); `turn_done` migrates the
active turn into `committed`.

```mermaid
flowchart LR
  Ev["dispatch(event)"] --> Reducer["produce() reducer"]
  Reducer -->|"streaming deltas"| AT["activeTurn[]"]
  Reducer -->|"turn_done"| Commit["committed[]"]
  AT -->|"item.text += chunk"| Path["fine-grained path-set"]
  Path --> Solid["Solid notifies only<br/>readers of that path"]
```

[Committed groups](src/state/committed-groups.ts) can retain their units while
the active turn changes. Flattening the two tiers separately allows the
renderer to preserve unchanged active rows as well. A width or theme change
can still invalidate an earlier measurement.

Collapse flags are owned by `ChatView` as view state (a `createStore` keyed by
item id). They survive within a view's lifetime and can be snapshotted via
`view.saveState()` / `view.restoreState()` when the view is torn down and re-created.

---

## 7. End-to-end flow: a streaming token

A streaming update first changes the active transcript. The same unit ID
can now refer to new data, so reusing a mounted row must not freeze its contents.

```mermaid
sequenceDiagram
  participant Store as Transcript
  participant Root as ChatRoot
  participant Units as Flattening
  participant Row as UnitRow
  participant Virt as Virtualizer
  Store->>Root: Active turn changes
  Root->>Units: Segment the updated content
  Units-->>Root: Updated unit view
  Root->>Row: Resolve visible unit by ID
  Row->>Row: Measure and render with its definition
  Row->>Virt: Report reserved height
  Virt-->>Root: Updated offsets
```

When a unit's height changes above the viewport, preserve the scroll anchor.
When the reader is following the end, keep the latest content in view. The
[committed row tests](src/committed-row-reuse.test.ts) exercise reuse while
the transcript changes.

---

## 8. Scroll virtualization in motion

[Viewport geometry](src/chat-root/chat-root-geometry.ts) computes an
overscanned range. At rest the buffer is symmetric. During a scroll there
is more room ahead of travel than behind. The same module decides which
mounted rows to retain.

```mermaid
sequenceDiagram
  participant Reader
  participant Root as ChatRoot
  participant Virt as Virtualizer
  participant Row as UnitRow
  Reader->>Root: Scroll
  Root->>Virt: Query visible range
  Virt-->>Root: Start and end indexes
  Root->>Root: Compute buffered unit IDs
  Root->>Row: Mount entering units and retain stable IDs
  Row->>Virt: Update estimated height after measurement
```

Scroll position changes the mounted set. It does not change the transcript.
A row's index can change after an insertion, so look up the current index
before reporting its height.

---

## 9. Caching strategy

See [the cache split](#cache-split) for ownership. [ChatCaches](src/core/caches.ts)
combines shared and conversation-specific caches for measurement and rendering.

- Reuse content-keyed results such as highlighting across conversations in
  the same context.
- Keep message parsing scoped to the conversation. Two conversations can
  use the same message ID for different text.
- Preserve object identity for unchanged committed groups, while allowing
  a different width or updated fonts to invalidate their geometry.
- Pass the active cache bundle to deep rendering components through
  [CachesContext](src/components/contexts/CachesContext.ts). Test changes to
  cache keys with both cold and warm renders.

---

## 10. How the concepts interact

A transcript item determines **what** to show. Its segmenter determines
**which units** exist. Each unit definition controls **how much room** it
needs and **how to draw** it. The virtualizer uses those heights to decide
**which units are visible**.

```mermaid
flowchart LR
  Store[Transcript] --> Segment[Segment items]
  Segment --> Units[Units by ID]
  Units --> View[Visible units]
  View --> Measure[Measure]
  View --> Render[Render]
  Measure --> Heights[Height index]
  Heights --> View
  Width[Width and theme] --> Measure
  State[View state] --> Render
```

Keep layout inputs consistent on the measure and render paths. A change
that affects a row's height must reach measurement. A paint-only change
does not require re-segmenting the conversation.

---

## Adding a new row kind

1. Define the transcript item and its stable identity in [the model](src/model.ts).
   Decide which updates change the item's structure and which only change its content.
2. Implement an `ItemSegmenter` using the examples in the
   [unit registry](src/components/engine/unit-registry.ts). Choose stable
   segment keys. Do not use the current viewport index as an ID.
3. Implement a `UnitDef` for each new unit kind. Use
   [the message definition](src/components/rows/message/message.def.tsx)
   as a reference for `defineUnit`, margins, optional preparation, estimates,
   measurement and the Solid component. A unit supplies its own content height.
   The engine resolves each gap from the adjacent units' margins and stores it
   on the following unit's `gapBefore`.
4. Register the item in `SEGMENTERS` and its units in `UNIT_REGISTRY`.
   Verify the empty, single-unit and multi-unit cases that apply to the item.
5. Add representative items to the appropriate fixtures. Check that a
   streaming change preserves IDs for unchanged units and that the next
   committed turn keeps the same content and spacing.
6. Add a browser height contract alongside the [existing tests](src/tests/).
   Compare reserved height with rendered content after resizing and after
   toggling any expandable parts. Test both the initial and settled heights
   for animated rows. Every suite must assert that it measured at least one
   row or block and rendered at least one DOM element, so a broken collector
   cannot pass vacuously.

Run `pnpm test:browser` at the repository root for the
`session-chat-ui-browser` project and `pnpm test:unit` for non-browser tests.
See [the test configuration](../../vitest.config.ts) for file selection.

## File map

| Concern | Files |
| --- | --- |
| Public API | `src/index.tsx` |
| Global context | `src/chat-context.ts` |
| Per-conversation state | `src/state/chat-state.ts`, `src/state/transcript.ts` |
| Per-mount view | `src/chat-view.tsx`, `src/ChatRoot.tsx` |
| Data model | `src/model.ts` |
| Markdown | `src/core/markdown/{document,parse,plain-text}.ts` |
| Measurement | `src/core/measure/*` (pretext), `src/components/rows/markdown/html/layout.ts` (DOM) |
| Virtualization | `src/core/virtualizer.ts`, `src/core/stick-to-bottom.ts` |
| Frame scheduler and tweens | `src/components/engine/frame-scheduler.ts`, `src/components/engine/tween-registry.ts` |
| Units and layout helpers | `src/core/units.ts`, `src/core/define.ts`, `src/core/compose.ts`, `src/core/layout/` |
| Rendering | `src/components/engine/UnitRow.tsx`, `src/components/rows/` |
| Segmentation and registry | `src/state/flatten.ts`, `src/components/engine/unit-registry.ts` |
| Caching | `src/core/caches.ts`, `src/state/committed-groups.ts` |
| Theme and metrics | `src/core/theme.ts`, `src/core/config.ts`, `src/components/engine/row-metrics.ts` |
| Contexts | `src/components/contexts/` |
