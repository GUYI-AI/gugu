import { createContext, useContext, type Accessor } from 'solid-js';

/**
 * Whether anyone can be looking: the view is shown and its window is on screen. A retained view keeps its model and DOM;
 * without a viewer nothing is measured, animated or ticked.
 */
export const ViewShownContext = createContext<Accessor<boolean>>(() => true);
export const useViewShown = () => useContext(ViewShownContext);

/**
 * Whether the view itself is shown, its window minimized or not. What a reader left in it (a running HTML page, a row
 * they touched) is released only when the view goes, never because the window did.
 */
export const ViewOpenContext = createContext<Accessor<boolean>>(() => true);
export const useViewOpen = () => useContext(ViewOpenContext);
