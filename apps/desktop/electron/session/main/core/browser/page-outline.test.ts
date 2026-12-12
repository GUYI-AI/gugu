import { expect, it } from 'vitest';
import { ariaLines, type AXNode } from './page-outline';

let nextId = 0;
interface Spec {
  role: string;
  name?: string;
  children?: Spec[];
  ignored?: boolean;
  value?: string;
  props?: Record<string, unknown>;
}
function tree(spec: Spec): AXNode[] {
  const nodes: AXNode[] = [];
  const add = (s: Spec, parentId?: string): string => {
    const nodeId = String(++nextId);
    const node: AXNode = {
      nodeId,
      ...(parentId ? { parentId } : {}),
      role: { value: s.role },
      ...(s.name !== undefined ? { name: { value: s.name } } : {}),
      ...(s.ignored ? { ignored: true } : {}),
      ...(s.value !== undefined ? { value: { value: s.value } } : {}),
      properties: Object.entries(s.props ?? {}).map(([name, value]) => ({ name, value: { value } })),
      backendDOMNodeId: Number(nodeId),
    };
    nodes.push(node);
    node.childIds = (s.children ?? []).map((child) => add(child, nodeId));
    return nodeId;
  };
  add(spec);
  return nodes;
}
const text = (t: string): Spec => ({ role: 'StaticText', name: t });
const button = (name: string, props?: Record<string, unknown>): Spec => ({ role: 'button', name, children: [text(name)], ...(props ? { props } : {}) });
const outline = (spec: Spec) => ariaLines(tree(spec)).map(({ depth, line }) => `${'  '.repeat(depth)}${line}`);

it('a line per node — role, name, states, a field\'s value once — wrappers folded, a name\'s own text not said twice, long text cut', () => {
  expect(outline({
    role: 'RootWebArea',
    children: [
      { role: 'generic', children: [{ role: 'heading', name: 'Votes', props: { level: 1 }, children: [text('Votes')] }] },
      { role: 'textbox', name: 'API key', value: 'fc-F••••WXYZ', children: [text('fc-F••••WXYZ')] },
      button('Preview', { pressed: true }),
      { role: 'button', name: 'Hidden', ignored: true },
      { role: 'list', children: [{ role: 'listitem', children: [{ role: 'ListMarker', name: '•' }, text('火锅 2 票')] }] },
      { role: 'paragraph', children: [text('长'.repeat(10_000))] },
    ],
  })).toEqual([
    'heading "Votes" [level=1]',
    'textbox "API key": "fc-F••••WXYZ"',
    'button "Preview" [pressed]',
    'list',
    '  listitem',
    '    text: "火锅 2 票"',
    'paragraph',
    expect.stringMatching(/^ {2}text: "长+…$/),
  ]);
});
