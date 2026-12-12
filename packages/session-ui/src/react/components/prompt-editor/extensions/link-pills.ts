import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { Node } from '@tiptap/pm/model';
import { linkPillReferences, type LinkPillReference } from '@gugu/session-shared/markdown/dialect';
import { linkMentionAttrs } from '../serialize';
import type { DraftLinkName, PromptLinkResolver } from '../link-resolver';

type Range = { from: number; to: number };
type Pending = Range & { key: object; source: string; reference: LinkPillReference };
type Lookup = { resolve: PromptLinkResolver; messageChat?: string };
type LinkEdit = { read?: Range; done?: object };
const links = new PluginKey<Pending[]>('draftLinkNames');

/** The post-transaction range newly introduced by a paste or a restored draft. */
export function readDraftLinks(tr: Transaction, range: Range) {
  return tr.setMeta(links, { read: range } satisfies LinkEdit);
}

/** The edit only changed how unchanged source text is drawn, not what the author wrote. */
export function isDraftLinkDisplayEdit(tr: Transaction): boolean {
  return Boolean((tr.getMeta(links) as LinkEdit | undefined)?.done && tr.docChanged);
}

function scan(doc: Node, range: Range, chat?: string): Pending[] {
  const added: Pending[] = [];
  doc.nodesBetween(range.from, range.to, (node, pos) => {
    if (!node.isText || !node.text) return;
    for (const reference of linkPillReferences(node.text, chat)) {
      const { start, end } = reference;
      const from = pos + start;
      const to = pos + end;
      if (from >= range.from && to <= range.to) {
        added.push({ key: {}, from, to, source: node.text.slice(start, end), reference });
      }
    }
  });
  return added;
}

function remap(pending: Pending, tr: Transaction): Pending | null {
  let { from, to } = pending;
  for (const map of tr.mapping.maps) {
    let changed = false;
    map.forEach((start, end) => { if (start < to && end > from) changed = true; });
    if (changed) return null;
    from = map.map(from, 1);
    to = map.map(to, -1);
  }
  return { ...pending, from, to };
}

function complete(view: EditorView, key: object, name: DraftLinkName | null, chat?: string) {
  const pending = links.getState(view.state)?.find(item => item.key === key);
  if (!pending) return;
  const tr = view.state.tr.setMeta(links, { done: key } satisfies LinkEdit).setMeta('addToHistory', false);
  // A letter next to the span may have extended the URL, without changing the text inside the old range.
  const same = name && scan(view.state.doc, pending, chat).some(item =>
    item.from === pending.from && item.to === pending.to && item.source === pending.source);
  if (name && same) {
    const attrs = linkMentionAttrs(pending.reference.href, name, pending.source);
    tr.replaceWith(pending.from, pending.to, view.state.schema.nodes.mention!.create(attrs));
    if (view.hasFocus()) tr.scrollIntoView();
  }
  view.dispatch(tr);
}

export function buildDraftLinkPills(lookup: () => Lookup | null) {
  return Extension.create({
    name: 'draftLinkPills',
    addProseMirrorPlugins() {
      return [new Plugin<Pending[]>({
        key: links,
        state: {
          init: () => [],
          apply(tr, pending) {
            const edit = tr.getMeta(links) as LinkEdit | undefined;
            if (!edit && !tr.docChanged) return pending;
            const remaining = pending.flatMap(item => item.key === edit?.done ? [] : remap(item, tr) ?? []);
            const scope = edit?.read && lookup();
            return scope && edit?.read ? remaining.concat(scan(tr.doc, edit.read, scope.messageChat)) : remaining;
          },
        },
        view() {
          const started = new WeakSet<object>();
          const viewLife = new AbortController();
          return {
            update(view) {
              const scope = lookup();
              for (const { key, reference } of links.getState(view.state) ?? []) {
                if (started.has(key)) continue;
                started.add(key);
                // Even a synchronous name starts after the editor's original transaction has finished updating.
                void Promise.resolve().then(() => scope?.resolve(reference, scope.messageChat, viewLife.signal) ?? null).catch(() => null)
                  .then((name) => { if (!viewLife.signal.aborted) complete(view, key, lookup() === scope ? name : null, scope?.messageChat); });
              }
            },
            destroy() { viewLife.abort(); },
          };
        },
      })];
    },
  });
}
