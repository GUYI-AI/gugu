import type { CommandId } from '@shared/commands';

/** Stateful row navigation can clear a pending gesture on a command, but never act on its key again. */
type KeyLayer = (event: KeyboardEvent, owner?: CommandId) => void;
const documentLayers = new WeakMap<Document, Set<KeyLayer>>();
export function registerKeyLayer(layer: KeyLayer, doc = document): () => void {
  const layers = documentLayers.get(doc) ?? new Set<KeyLayer>();
  documentLayers.set(doc, layers);
  layers.add(layer);
  return () => { layers.delete(layer); };
}

export function notifyKeyLayers(doc: Document, event: KeyboardEvent, owner?: CommandId): void {
  for (const layer of documentLayers.get(doc) ?? []) layer(event, owner);
}
