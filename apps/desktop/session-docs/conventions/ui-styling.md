# UI Styling Conventions

This guide covers styles in [session-ui](../../../../packages/session-ui/).
The system uses [vanilla-extract](https://vanilla-extract.style/) (VE) with CSS `@layer`
ordering, shared recipes, and composition over inheritance.

## Core Principle: One Owner Per Property

Every CSS property on an element should have exactly **one authoritative source** of truth.
When two rules set the same property at the same specificity, source order decides —
which is fragile and hard to reason about.

**Anti-pattern (two owners fighting):**
```ts
// primitive: always sets padding 0.25rem
export const comboboxList = style({ padding: '0.25rem' });
// consumer: also sets padding → source-order roulette
export const list = style({ padding: '0.25rem' });
```

**Correct (single owner):**
```ts
// primitive owns padding; consumer just composes it
// consumer delegates to primitive, no override
<ComboboxList> {/* no extra className needed */}
```

## State = Variant, Not Higher-Specificity Selector

Express component state through `data-*` attributes handled inside the owning
`style()` or `recipe()`, not by adding specificity from the outside.

**Anti-pattern (state via higher specificity):**
```ts
// parent component pushing state into child via specificity escalation
globalStyle(`${someParent} ${childClass}`, { padding: 0 });
```

**Correct (state-owned selector inside the primitive):**
```ts
export const comboboxList = style({
  padding: '0.25rem',
  selectors: {
    '&[data-empty]': { padding: 0 },  // library-owned state drives own style
  },
});
```

## No globalStyle Across Component Boundaries

`globalStyle` with a multi-segment selector that crosses a component boundary
(e.g. `${parentClass} [data-slot="child"]`) creates invisible coupling.
If the child's class changes, the parent silently breaks.

**Anti-pattern (cross-boundary globalStyle):**
```ts
// a popup's css.ts reaching into a field's internals
globalStyle(`${popupContent} [data-slot="field"]`, {
  borderRadius: 0,
  boxShadow: 'none',
});
```

**Correct (variant prop on the child):**
```ts
// field.css.ts adds an "embedded" variant
export const field = recipe({
  variants: {
    variant: {
      embedded: { borderRadius: 0, boxShadow: 'none' },
    },
  },
});
// consumer passes the variant explicitly
<Field variant="embedded" />
```

## Prefer Composition Over Inheritance

Reuse styles by **composing** `style()` arrays rather than inheriting through
class hierarchies or overrides.

```ts
// compose shared base into component-specific style
export const modelRow = style([
  menuRow,                 // shared menu row (recipes/menu.css)
  { alignItems: 'flex-start' },
]);
```

VE's `style([...])` merges multiple style objects/classes into one atomic class at
build time. The `recipe()` base also accepts an array:
```ts
recipe({ base: [sharedBase, { componentSpecific: '...' }] })
```

## SVG Sizing: Use svg-helpers

Use the shared helpers from `@styles/effects/svg-helpers.css` instead of hand-rolling
`globalStyle` for SVG sizing.

| Helper | Effect |
|--------|--------|
| `svgContainer` | `svg { pointer-events: none; flex-shrink: 0 }` |
| `svgDefaultSize` | `svg:not([class*='size-']) { width: 1rem; height: 1rem }` |
| `svgSmSize` | `svg:not([class*='size-']) { width: 0.75rem; height: 0.75rem }` |
| `svgTextSize` | same as default (alias for inline text contexts) |

```ts
export const menuItem = style([svgContainer, svgDefaultSize, { /* ... */ }]);
```

## Shared Recipes for Common Patterns

### menu (one look for every menu)

`@styles/recipes/menu.css` — the surface, row, 20px icon slot, trailing check, chevron, separator, group label,
note and search field of every menu and list popup, the host's (`apps/desktop/src/components/ui/Menu.tsx`) and
this package's (composer menus, `@` popup, ComboboxPopover, DropdownMenu). Its rules sit in the `recipes` layer,
so a Tailwind utility on one menu still adjusts it. ❌ A second row, tick or surface style for a menu.

```ts
import * as menu from '@session-ui/styles/recipes/menu.css';

<Combobox.Item className={menu.menuRow}>…<Check className={menu.menuRowCheck} /></Combobox.Item>
```

### popupSurface + popupShadow

`@styles/recipes/popup-surface.css` — base style for floating popup containers with
the animation keyframe selectors and visual properties already wired up.

```ts
import { popupSurface, popupShadow } from '@styles/recipes/popup-surface.css';

export const myMenu = style([
  popupSurface,
  popupShadow,
  { minWidth: '12rem', padding: '0.25rem' },
]);
```

For tooltips, popovers and dialogs. A menu's surface is `menu.menuSurface`.

### Input bare prop

`Input` accepts a `bare` boolean that strips its standalone border/shadow/focus ring, for an input drawn inside another field.

## CSS @layer Discipline

[layers.css.ts](../../../../packages/session-ui/src/styles/layers.css.ts) declares the layer order.

- For `reset` and `base`, see `packages/session-ui/src/styles/reset.css.ts` and `packages/session-ui/src/styles/base.css`.
- `recipes` — component `style()` and `recipe()` output (target destination)
- `utilities` — `sx()` sprinkles; always overrides component styles

**Migration path:** To place a style in the `recipes` layer, wrap properties inside
`'@layer': { recipes: { ... } }`:

```ts
export const foo = style({
  '@layer': {
    recipes: {
      color: vars.foreground,
      selectors: { '&:hover': { backgroundColor: vars.surfaceHover } },
    },
  },
});
```

> **Important:** Unlayered styles always beat ALL layered styles. The migration must
> be coordinated — mixing layered and unlayered styles for the same property on the
> same element will make the unlayered one always win regardless of intent.
> Migrate an entire property-ownership group at once.

## Overrides Go Through utilities Layer

If a consumer genuinely needs to override a component style (rare), use the
`utilities` layer rather than adding specificity:

```ts
// Correct: opt into utilities layer to predictably win
export const myOverride = style({
  '@layer': {
    utilities: { padding: '0.5rem' },
  },
});
```

Avoid using `!important`. If you find yourself reaching for it, the owning
component should expose a variant or `data-*` hook instead.

## Checklist for New Component Styles

- [ ] One style definition owns each property on the element
- [ ] Interactive states expressed as `data-*`-keyed selectors inside the owning style
- [ ] No `globalStyle` with multi-segment selectors crossing component boundaries
- [ ] SVG sizing via `svgContainer`/`svgDefaultSize`/`svgSmSize` composition
- [ ] Menus and list popups use `@styles/recipes/menu.css` (surface, rows, check)
- [ ] Other popup containers compose `popupSurface` + `popupShadow`
- [ ] No `!important` — expose a variant or compound variant instead
