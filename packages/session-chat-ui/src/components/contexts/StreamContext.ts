/**
 * StreamContext — whether a row's message is still streaming.
 *
 * Provided by every row that draws a reply's blocks (AssistantRender, and the
 * conversation bubble the agent-conversation layout draws replies in) while the
 * message is streaming; null for messages that mount committed. A context value
 * is read once, so a row whose message commits keeps it: readers call it.
 *
 * An html block leaves the code block the reply is still writing uncoloured.
 * Streamed text is drawn as it arrives, with no fade.
 */

import { createContext, useContext } from 'solid-js';
import type { Accessor } from 'solid-js';

export const StreamContext = createContext<Accessor<boolean> | null>(null);

/** True while the row's message is still streaming; null outside a streaming row. */
export const useStreaming = (): Accessor<boolean> | null => useContext(StreamContext);
