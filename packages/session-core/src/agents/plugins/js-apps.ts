/** Apps that agents reach only through the built-in `js` tool: no session is handed an MCP server of theirs. */
export const JS_APP_NAMES = ['browser-use', 'computer-use'] as const;
export type JsAppName = (typeof JS_APP_NAMES)[number];
