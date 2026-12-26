let run: () => Promise<unknown> = () => Promise.resolve();
let startupSweep: Promise<unknown> = Promise.resolve();

/** 发起并记下宿主启动时那一次清扫(startTmuxBackendStartupSweep 发起,只发起一次)。 */
export function setTmuxBackendStartupSweep(sweep: () => Promise<unknown>): void {
  run = sweep;
  startupSweep = run();
  startupSweep.catch(() => undefined);
}

/** 启动清扫落定(没发起过 = 已落定)。要按名字改 tmux 会话的启动步骤先等它,免得改到一半被它当孤儿收掉。 */
export function tmuxBackendStartupSweepSettled(): Promise<unknown> {
  return startupSweep.catch(() => undefined);
}

/**
 * Asked before every start of a session or a terminal. The sweep fails when an engine on a tmux server of another version
 * did not end: nothing may start until it has, so each new try ends it again.
 */
export async function earlierTmuxServerEnded(): Promise<void> {
  const tried = startupSweep;
  await tried.catch(() => {
    if (startupSweep === tried) startupSweep = run();
    return startupSweep;
  });
}
