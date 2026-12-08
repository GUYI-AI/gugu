import { createElement, Fragment, type ComponentType, type CSSProperties, type ReactNode } from 'react'
import type { Element, Root, RootContent } from 'hast'

/** A tag drawn by a component instead of the element itself: it gets the element's props plus its hast `node`. */
export type HastComponents = Partial<Record<string, ComponentType<Record<string, unknown> & { node: Element; children?: ReactNode }>>>

// React warns about (and drops) whitespace text inside these: HTML puts none there either.
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr'])

/** `a:b; --c-d: e` → `{ a: 'b', '--c-d': 'e' }`, other names camel-cased (KaTeX's inline sizes, our own vars). */
function styleObject(style: string): CSSProperties {
  const out: Record<string, string> = {}
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    const name = declaration.slice(0, colon).trim()
    if (!name) continue
    out[name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = declaration.slice(colon + 1).trim()
  }
  return out
}

/** hast names its properties as the DOM does, React's names; only `data*` / `aria*` go back to their attribute form. */
function propsOf(element: Element): Record<string, unknown> {
  const props: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(element.properties)) {
    if (value === null || value === undefined || value === false) continue
    const attribute = /^(data|aria)[A-Z]/.test(name) ? name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`) : name
    props[attribute] = name === 'style' && typeof value === 'string' ? styleObject(value) : Array.isArray(value) ? value.join(' ') : value
  }
  return props
}

function toNode(node: RootContent, key: number, components: HastComponents, parent: string): ReactNode {
  if (node.type === 'text') return TABLE_PARTS.has(parent) && !node.value.trim() ? null : node.value
  // The sanitized dialect leaves elements and text only (no comments, no raw HTML): anything else is a pipeline bug.
  if (node.type !== 'element') throw new Error(`markdown: unexpected hast node ${node.type}`)
  // Spread, as JSX passes them: a lone child is the child itself (a link's words are a string, not a list of one).
  const children = node.children.map((child, index) => toNode(child, index, components, node.tagName))
  const component = components[node.tagName]
  const props = { ...propsOf(node), key }
  return component ? createElement(component, { ...props, node }, ...children) : createElement(node.tagName, props, ...children)
}

/** A sanitized hast tree as React elements, each tag in `components` drawn by its component. */
export function hastToReact(tree: Root, components: HastComponents): ReactNode {
  return createElement(Fragment, null, ...tree.children.map((child, index) => toNode(child, index, components, '')))
}
