export type MenuCommand = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export type MenuFrame = { send: MenuCommand; close(): Promise<void> };
export type MenuPage = {
  hostCommand?: MenuCommand;
  hostFrame?(frameId: string): Promise<MenuFrame | null>;
};

type FrameTree = { frame: { id: string; loaderId: string }; childFrames?: FrameTree[] };
type NodeLocation = { backendNodeId: number; frameId?: string };
type NodeDescription = { node: { frameId?: string; localName: string } };
const WORLD = 'gugu:browser-context-menu';

function findFrame(tree: FrameTree, id: string): FrameTree['frame'] | undefined {
  if (tree.frame.id === id) return tree.frame;
  for (const child of tree.childFrames ?? []) {
    const frame = findFrame(child, id);
    if (frame) return frame;
  }
}

async function frameTree(send: MenuCommand): Promise<FrameTree> {
  return (await send('Page.getFrameTree', {}) as { frameTree: FrameTree }).frameTree;
}

async function nodeAt(send: MenuCommand, x: number, y: number): Promise<NodeLocation> {
  const { cssVisualViewport } = await send('Page.getLayoutMetrics', {}) as {
    cssVisualViewport: { clientWidth: number; clientHeight: number };
  };
  return send('DOM.getNodeForLocation', {
    x: Math.floor(x * (cssVisualViewport.clientWidth - 1)),
    y: Math.floor(y * (cssVisualViewport.clientHeight - 1)),
  }) as Promise<NodeLocation>;
}

async function enterFrame(send: MenuCommand, id: number, x: number, y: number): Promise<{ x: number; y: number }> {
  const { cssVisualViewport } = await send('Page.getLayoutMetrics', {}) as {
    cssVisualViewport: { clientWidth: number; clientHeight: number };
  };
  const { model } = await send('DOM.getBoxModel', { backendNodeId: id }) as { model: { content: number[] } };
  const [left = 0, top = 0, right = 0, , , bottom = 0] = model.content;
  return {
    x: (x * (cssVisualViewport.clientWidth - 1) - left) / Math.max(1, right - left - 1),
    y: (y * (cssVisualViewport.clientHeight - 1) - top) / Math.max(1, bottom - top - 1),
  };
}

async function hitNode(page: MenuPage, frame: MenuFrame, x: number, y: number, depth: number): Promise<{
  frame: MenuFrame; frameId: string; node: NodeLocation;
}> {
  const tree = await frameTree(frame.send);
  const node = await nodeAt(frame.send, x, y);
  const result = { frame, frameId: node.frameId ?? tree.frame.id, node };
  if (!page.hostFrame || depth >= 8) return result;
  const { node: description } = await frame.send('DOM.describeNode', { backendNodeId: node.backendNodeId }) as NodeDescription;
  if (description.localName !== 'iframe' || !description.frameId) return result;
  const coordinates = await enterFrame(frame.send, node.backendNodeId, x, y);
  if (coordinates.x < 0 || coordinates.x > 1 || coordinates.y < 0 || coordinates.y > 1) return result;
  const child = await page.hostFrame(description.frameId);
  if (!child) return result;
  try {
    const hit = await hitNode(page, child, coordinates.x, coordinates.y, depth + 1);
    return { ...hit, frame: { send: hit.frame.send, close: async () => {
      await hit.frame.close();
      await frame.close();
    } } };
  } catch (error) {
    await child.close();
    throw error;
  }
}

export async function menuHit(page: MenuPage, x: number, y: number, snapshot: string) {
  if (!page.hostCommand) return;
  const root = { send: page.hostCommand.bind(page), close: async () => {} };
  const main = (await frameTree(root.send)).frame;
  const hit = await hitNode(page, root, x, y, 0);
  const send = hit.frame.send;
  try {
    const frame = findFrame(await frameTree(send), hit.frameId);
    if (!frame?.loaderId) { await hit.frame.close(); return; }
    const { executionContextId } = await send('Page.createIsolatedWorld', {
      frameId: frame.id, worldName: WORLD,
    }) as { executionContextId: number };
    const { object } = await send('DOM.resolveNode', {
      backendNodeId: hit.node.backendNodeId, executionContextId,
    }) as { object: { objectId?: string } };
    if (!object.objectId) { await hit.frame.close(); return; }
    const nodeId = object.objectId;
    try {
      const captured = await send('Runtime.callFunctionOn', {
        objectId: nodeId,
        functionDeclaration: `function () { return (${snapshot})(this.nodeType === 1 ? this : this.parentElement); }`,
      }) as { result?: { objectId?: string }; exceptionDetails?: unknown };
      const objectId = captured.result?.objectId;
      if (!objectId || captured.exceptionDetails) { await hit.frame.close(); return; }
      return {
        send, objectId,
        async stillCurrent() {
          return (await frameTree(root.send)).frame.loaderId === main.loaderId
            && findFrame(await frameTree(send), frame.id)?.loaderId === frame.loaderId;
        },
        async close() {
          await send('Runtime.releaseObject', { objectId }).catch(() => {});
          await hit.frame.close();
        },
      };
    } finally {
      await send('Runtime.releaseObject', { objectId: nodeId }).catch(() => {});
    }
  } catch (error) {
    await hit.frame.close();
    throw error;
  }
}
