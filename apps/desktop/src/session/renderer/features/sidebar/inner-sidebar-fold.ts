import { createContext } from 'react';
import { setSidebarFold, sidebarFolds } from './sidebar-folds';

// The conversation list belongs to the screen. Only an explicit fold changes its persisted state;
// opening a topic, switching focused message blocks, or splitting the message area leaves it alone.
export const screenColumnFolded = (): boolean => sidebarFolds.has('inner');
export const setScreenColumnFolded = (folded: boolean): void => setSidebarFold('inner', folded);

/** The fold button controls the screen's shared conversation list. */
export const FoldThisColumn = createContext<(() => void) | null>(null);
