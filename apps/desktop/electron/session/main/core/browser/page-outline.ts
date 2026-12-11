/** A page as a person reads it: its accessibility tree, a line each control, and where a hand goes on one. */

/** A node of CDP's `Accessibility.getFullAXTree`, the fields read here. */
export interface AXNode {
  nodeId: string;
  parentId?: string;
  childIds?: string[];
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value?: { value?: unknown } }[];
  backendDOMNodeId?: number;
}

/** Nodes that only wrap others: no line of their own. */
const WRAPS = new Set(['generic', 'none', 'presentation', 'InlineTextBox', 'LineBreak', 'RootWebArea', 'WebArea', 'ListMarker', 'Ignored']);
/** A field's text is its value: said once. */
const FIELD = /^(textbox|searchbox|combobox|spinbutton)$/i;
const STATES = ['checked', 'pressed', 'expanded', 'selected', 'disabled', 'level'];
const LINE_MAX_CHARS = 300;

const roleOf = (node: AXNode) => String(node.role?.value ?? '');
const norm = (text: string) => text.replace(/\s+/g, ' ').trim();
const nameOf = (node: AXNode) => norm(String(node.name?.value ?? ''));
const said = (node: AXNode) => `${roleOf(node)}${nameOf(node) ? ` ${JSON.stringify(nameOf(node))}` : ''}`;
const property = (node: AXNode, name: string) => node.properties?.find((p) => p.name === name)?.value?.value;

/** An outline's lines, each with the node it says: role, name, states, a field's value; wrappers folded away, text its parent's name already says left out. */
export function ariaLines(nodes: AXNode[]): { node: AXNode; depth: number; line: string }[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const lines: { node: AXNode; depth: number; line: string }[] = [];
  const say = (node: AXNode, depth: number, line: string) => lines.push({ node, depth, line: line.length > LINE_MAX_CHARS ? `${line.slice(0, LINE_MAX_CHARS)}…` : line });
  const walk = (node: AXNode, depth: number, saidName: string) => {
    const role = roleOf(node);
    const name = nameOf(node);
    if (role === 'StaticText') {
      if (name && !saidName.includes(name)) say(node, depth, `text: ${JSON.stringify(name)}`);
      return;
    }
    const folded = node.ignored || !role || WRAPS.has(role);
    if (!folded) {
      const states = STATES.flatMap((state) => {
        const value = property(node, state);
        return value === true || value === 'true' ? [` [${state}]`] : value === undefined || value === false || value === 'false' || value === '' ? [] : [` [${state}=${String(value)}]`];
      });
      const value = node.value?.value;
      say(node, depth, `${role}${name ? ` ${JSON.stringify(name)}` : ''}${states.join('')}${value !== undefined && value !== '' ? `: ${JSON.stringify(String(value))}` : ''}`);
      if (FIELD.test(role)) return;
    }
    for (const child of (node.childIds ?? []).flatMap((id) => byId.get(id) ?? [])) walk(child, folded ? depth : depth + 1, folded ? saidName : name || saidName);
  };
  const root = nodes.find((node) => !node.parentId || !byId.has(node.parentId));
  if (root) walk(root, 0, '');
  return lines;
}

type Cdp = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

export async function readNodes(cdp: Cdp, frameId?: string): Promise<AXNode[]> {
  await cdp('Accessibility.enable');
  return ((await cdp('Accessibility.getFullAXTree', frameId ? { frameId } : {})) as { nodes: AXNode[] }).nodes;
}

/** Where a person's hand goes on it: shown, not disabled, scrolled to. */
export async function centreOf(cdp: Cdp, node: AXNode): Promise<{ x: number; y: number }> {
  if (property(node, 'disabled') === true) throw new Error(`${said(node)} is disabled`);
  const backendNodeId = node.backendDOMNodeId;
  // An element not rendered fails to scroll too: the box read below says so.
  await cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => undefined);
  const box = await (cdp('DOM.getBoxModel', { backendNodeId }) as Promise<{ model: { border: number[] } }>).catch(() => null);
  const quad = box?.model.border ?? [];
  const [x0, y0, x1, , , y2] = quad as number[];
  if (quad.length < 8 || x1! - x0! < 1 || y2! - y0! < 1) throw new Error(`${said(node)} is not shown`);
  return { x: (x0! + x1!) / 2, y: (y0! + y2!) / 2 };
}
