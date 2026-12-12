import { createContext, useContext, type ReactNode } from 'react';

/**
 * @@@block-frame — a block's ⋮⋮ and its 「取消并排」 ×, one box (index.css) with one source: the block's place (BlockFrame in
 * block-grip.tsx, given by screen-frame BlockSlot or the task page over it). What the block shows only marks where they go: its
 * first strip (TabStripShell `frameStart`) and the end of its own controls (BlockEdgeActions). Off the screen (its own
 * window) a block has neither. Kept apart from block-grip so a tab strip reads it without the screen's actions.
 */
export const BlockFrameContext = createContext<{ grip: ReactNode; close: ReactNode }>({ grip: null, close: null });
export const useBlockFrameGrip = (): ReactNode => useContext(BlockFrameContext).grip;
