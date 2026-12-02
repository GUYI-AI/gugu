import { app } from 'electron'
import { log } from '@main/lib/logger'
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer'
import { sessionBootTasks } from './core/boot-tasks'
import { takeLastExit } from '../../foundation/lib/exit-reason'
import { reconcileSurvivorsWithPresence } from '@main/core/agent-hooks/presence-interrupt'
import { closeInterruptedRunIntervals } from '@main/core/usage/run-interval-recorder'
import { claimDataDir, dataDirHeldByAnotherHost } from '@main/core/data-dir-occupancy'
import { claimInterruptedDispatches } from '@main/core/sessions/sendMessage'
import { claimInterruptedDeferredMessages } from '@main/core/sessions/session-deferred-messages'
import { commitLeftRunningTurns } from '@main/core/sessions/session-journal'
import { listTmuxSessionNames } from '@main/core/pty/tmux-session-name'
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context'

export async function recoverInterruptedSessionHostWork() {
  // @@@5080 收残之前先问一句:这份数据目录现在还有别的活宿主在用吗?
  //
  // 下面这几段做的是「上一个进程死了,收干净它的残留」,判据是「我刚启动」—— 那句话只在
  // **一台机器一个宿主**时等于「库里标着正在跑的都是残留」。owner 定的用法(不同时开两个;
  // 真要开两个就各用各的位置)让这个前提成立,但那是纪律不是闸:不小心开了两个时,
  // 后果是**静默且不可撤的** —— 另一个宿主正在干活的 agent 被判停、正在发的消息被判失败。
  //
  // 两边的代价不对称:收不了残 = 几行状态过时,下次独占启动会收掉;误收别人的 = 数据损坏。
  // ⇒ 有人占着就**跳过并喊一声**,❌ 不硬收。
  const dataDir = app.getPath('userData')
  const occupancy = dataDirHeldByAnotherHost(dataDir)
  // Terminal records to read once at boot; the persisted facts are read here, before the sweep settles their status.
  let updateInterrupted: string[] = []
  let lastExit: ReturnType<typeof takeLastExit> = { reason: 'unclean', at: null }
  let presenceReconciliation = Promise.resolve()
  // 先宣告再收残:占用判定明确排除本进程的 pid,所以宣告不会让自己跳过自己的收残;
  // 而先宣告能把「两个宿主几乎同时开机、都读到『没人占』」的窗口收窄到写文件那一瞬。
  // (❌ 不为此上文件级互斥锁:那一瞬撞上的后果 = 退回今天的行为,不是新的损坏。)
  claimDataDir(dataDir)
  if (occupancy.held) {
    log.warn(
      `[session-host] 这份数据目录正被另一个活着的宿主(pid ${occupancy.byPid})使用 —— `
        + '跳过开机收残,以免把它正在跑的会话判成停止、正在发的消息判成失败。'
        + '两个宿主要同时跑就各配各的 GUGU_TASK_HOST_USER_DATA。'
    )
  } else {
    // 用量页的运行区间:上一个进程没来得及收口的,按它最后一次心跳收 —— 与下面的状态收残同一道闸
    // (别的活宿主占着这份数据目录时,它那几段区间还开着是对的)。
    sessionBootTasks.runSync('run-interval-sweep', '', closeInterruptedRunIntervals)
    // 收残只收引擎随上一个进程没了的会话;在 tmux 里活下来的照旧在跑。tmux 只问这一次,所有会话按同一份列表判。
    // 没有服务器由下层明确返回空集;读取失败不授权把未知的存活状态写成已停止。
    const tmuxSessionNames = await listTmuxSessionNames(new LocalExecutionContext()).catch((error: unknown) => {
      log.error('[session-host] 无法读取 tmux 会话清单，保留原会话状态', { error: String(error) })
      return null
    })
    if (tmuxSessionNames !== null) {
      lastExit = takeLastExit(dataDir)
      updateInterrupted = await sessionBootTasks.run('status-sweep', '', () => agentStatusWriter.settleAfterRestart(tmuxSessionNames, lastExit.reason)) ?? []
      // The turns the last host died in: what they had streamed goes to the journal, as stopped, before any session runs.
      await sessionBootTasks.run('running-turn-sweep', '', commitLeftRunningTurns)
      presenceReconciliation = reconcileSurvivorsWithPresence(tmuxSessionNames)
    }
    // 上一个进程投到一半就没了的消息：现在认领为「结果未知」终态（不能重投，只能如实说）。
    // 必须在任何人看见会话之前做完 —— 正常在途不经过这里，所以新建会话不会闪这条提示。
    sessionBootTasks.runSync('dispatch-sweep', '', claimInterruptedDispatches)
    sessionBootTasks.runSync('deferred-sweep', '', claimInterruptedDeferredMessages)
  }
  return { updateInterrupted, lastExit, presenceReconciliation }
}
