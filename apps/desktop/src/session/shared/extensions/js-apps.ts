import type { JsAppName } from '@gugu/session-core/agents/plugins';

/**
 * Apps that give agents no tools of their own any more, and what agents do instead. Whatever version is installed, its
 * tools are neither listed nor callable by an agent; a person's own pages of them stay.
 */
export const JS_APPS: Readonly<Record<string, string>> = {
  'browser-use': 'js: await cua.getState(), then cua.createBrowserTab or cua.getTab. Web pages need no App',
  'computer-use': 'js: await cua.getState(), then cua.getApp({ windowId }) to inspect an open window. Native desktop apps are read-only.',
} satisfies Record<JsAppName, string>
