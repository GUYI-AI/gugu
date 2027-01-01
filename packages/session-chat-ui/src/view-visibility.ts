/*
 * PERFORMANCE RULE. NO FUCKING SHORTCUTS.
 *
 * DO NOT MAKE A NUMBER LOOK GOOD BY SKIPPING THE DAMN WORK WHEN NOBODY IS LOOKING (WINDOW MINIMIZED,
 * COVERED, TRAYED, WHATEVER). THAT HIDES THE SHITTY COST, IT DOES NOT REMOVE IT.
 * ALWAYS DESIGN AND MEASURE FOR THE GODDAMN WORST CASE: VISIBLE, STREAMING, LONG CONVERSATION, SLOW MACHINE.
 * IF THE WORST CASE IS TOO SLOW, MAKE THE FUCKING WORK ITSELF CHEAPER.
 */
import { createContext, useContext, type Accessor } from 'solid-js';

/** A retained view keeps its model and DOM; only height measurement pauses off screen. */
export const ViewShownContext = createContext<Accessor<boolean>>(() => true);
export const useViewShown = () => useContext(ViewShownContext);
