import { onCleanup } from 'solid-js';
import type { ChatRootProps } from '../ChatRoot';
import type { ChatCommands } from '../commands';
import { collectViewportProtection, sameViewportProtection, type ViewportProtection } from '../core/viewport-protection';
import type { ChatState, ScrollMode } from '../state/chat-state';
import type { UnitsView } from '../state/flatten';
import type { FrameState } from './frame-state';
import { sameScrollMode } from './viewport-scroll';

type ProtectionReads = {
  frame: FrameState;
  scroller: () => HTMLDivElement | undefined;
  state: () => ChatState;
  units: () => UnitsView;
  commands: () => ChatCommands;
  anchor: () => ScrollMode;
  requestFrame: () => void;
};
type ProtectionReport = {
  model: ChatState;
  callback: NonNullable<ChatCommands['onViewportProtection']>;
  value: ViewportProtection;
};

function reportIsCurrent(deps: ProtectionReads, report: ProtectionReport, units: UnitsView): boolean {
  return deps.state() === report.model && deps.units() === units
    && deps.commands().onViewportProtection === report.callback && sameScrollMode(deps.anchor(), report.value.anchor);
}

export function createViewportProtection(deps: ProtectionReads) {
  const { frame, scroller, state, units, commands, anchor, requestFrame } = deps;
  let disposed = false;
  let lastReport: ProtectionReport | undefined;
  onCleanup(() => { disposed = true; lastReport = undefined; });

  return (indices: readonly number[]): void => {
    const callback = commands().onViewportProtection;
    if (!callback) { lastReport = undefined; return; }
    if (!scroller() || frame.shadowViewHeight <= 0) return;
    const model = state(), renderedUnits = units();
    const value = collectViewportProtection(indices, index => renderedUnits.at(index), anchor());
    if (lastReport?.model === model && lastReport.callback === callback && sameViewportProtection(lastReport.value, value)) return;
    const report = lastReport = { model, callback, value };
    // The host can trim resident rows after this geometry commit has finished.
    queueMicrotask(() => {
      if (disposed || lastReport !== report) return;
      if (frame.skipped || !scroller() || frame.shadowViewHeight <= 0) { lastReport = undefined; return; }
      if (!reportIsCurrent(deps, report, renderedUnits)) {
        lastReport = undefined;
        requestFrame();
        return;
      }
      callback(value);
    });
  };
}

export function createAtBottomReporter(props: Pick<ChatRootProps, 'onAtBottomChange'>) {
  let last: boolean | undefined;
  const resetAtBottom = () => { last = undefined; };
  const emitAtBottom = (value: boolean): void => {
    if (value === last) return;
    last = value;
    props.onAtBottomChange?.(value);
  };
  return { resetAtBottom, emitAtBottom };
}
