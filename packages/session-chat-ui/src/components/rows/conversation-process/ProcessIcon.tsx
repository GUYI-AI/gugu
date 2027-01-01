/** @jsxImportSource solid-js */
import type { ToolRunCategory } from '@session-chat/state/tool-run';
import { IconEdit, IconGlobe, IconSquareTerminal, IconUser } from '@session-chat/components/primitives/icons';
import { IconFileText } from '@session-chat/components/primitives/icons/IconFileText';
import { Dynamic } from 'solid-js/web';
import { processIcon } from './process-steps.css';

// Solar bodies from session-ui, which depends on this package.
const Search = () => <svg viewBox="0 0 24 24" innerHTML={"<g fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><circle cx=\"11.5\" cy=\"11.5\" r=\"9.5\"/><path stroke-linecap=\"round\" d=\"M18.5 18.5L22 22\"/></g>"} />;
/** Lucide `lightbulb` (ISC). The turn row and its thinking steps share it. */
export const Lightbulb = () => <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" /><path d="M9 18h6" /><path d="M10 22h4" /></svg>;
const Wrench = () => <svg viewBox="0 0 24 24" innerHTML={"<g fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><path d=\"M7.843 3.802C9.872 2.601 10.886 2 12 2s2.128.6 4.157 1.802l.686.406c2.029 1.202 3.043 1.803 3.6 2.792c.557.99.557 2.19.557 4.594v.812c0 2.403 0 3.605-.557 4.594s-1.571 1.59-3.6 2.791l-.686.407C14.128 21.399 13.114 22 12 22s-2.128-.6-4.157-1.802l-.686-.407c-2.029-1.2-3.043-1.802-3.6-2.791C3 16.01 3 14.81 3 12.406v-.812C3 9.19 3 7.989 3.557 7s1.571-1.59 3.6-2.792z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/></g>"} />;

const icons = {
  execute: IconSquareTerminal, commandDone: IconSquareTerminal, commandFailed: IconSquareTerminal, commandStopped: IconSquareTerminal,
  read: IconFileText, guide: IconFileText, plan: IconFileText, edit: IconEdit, search: Search, fetch: IconGlobe, thinking: Lightbulb,
  subagentLaunch: IconUser, subagentDone: IconUser, subagentFailed: IconUser, subagentStopped: IconUser,
  mcp: Wrench, hook: Wrench, tool: Wrench,
} satisfies Record<ToolRunCategory, () => unknown>;

export function ProcessIcon(props: { category: ToolRunCategory; height: number }) {
  return <span aria-hidden="true" data-process-icon={props.category} class={processIcon} style={{ height: `${props.height}px` }}>
    <Dynamic component={icons[props.category]} />
  </span>;
}
