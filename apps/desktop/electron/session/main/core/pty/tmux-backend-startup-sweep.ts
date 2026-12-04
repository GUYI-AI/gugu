let startupSweep: Promise<unknown> = Promise.resolve();

/** 记下宿主启动时那一次清扫(startTmuxBackendStartupSweep 发起,只发起一次)。 */
export function setTmuxBackendStartupSweep(sweep: Promise<unknown>): void {
  startupSweep = sweep;
}

/** 启动清扫落定(没发起过 = 已落定)。要按名字改 tmux 会话的启动步骤先等它,免得改到一半被它当孤儿收掉。 */
export function tmuxBackendStartupSweepSettled(): Promise<unknown> {
  return startupSweep;
}
