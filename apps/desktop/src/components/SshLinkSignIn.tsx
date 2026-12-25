import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { serverMachineNotices, serverSupportsConfirmedRestart } from '@gugu/core/cloud/serverMachineHealth'
import { readServerVersionSwitchBusyAgents, restartServerVersionNow, retryServerVersionMatch } from '../lib/serverVersionRetry'
import type { Device } from '@gugu/core/shared/types/chat'
import { reportedSshUpdate } from '../lib/sshLinkOnline'
import { openDeviceRecovery } from '@/lib/deviceActionsIntent'
import type { SshLinkFailure } from '../../shared/ssh-link'
import { markSshAsking, useSshPromptTarget, useSshStatusShown, sshLinkNoticeReason, type SshLinkNotice } from '../lib/sshLinkNotice'
import {
  answerSshSignInPrompt,
  isSshMachine,
  requestSshServerUpgrade,
  sshReinstallCommand,
  subscribeSshSignInPrompts,
  subscribeSshUpgradeEvents,
} from '../lib/sshLinkChannel'
import type { SshPrompt } from '../session/shared/ssh-prompt'
import { useDevicesStore } from '../store/devicesContext'
import { canRestartServerUpdate } from '../lib/deviceRowModel'
import { useSessionMessages } from '../session/renderer/localization/use-session-messages'
import { SshPromptCard } from './settings/addServer/SshPromptCard'
import { CommandBlock } from './settings/addServer/CommandBlock'
import { MissingDownloadSite } from './settings/addServer/SelfHostingGuide'
import { Server } from '@/lib/icons'
import { useToast } from './toastContext'
import { persistentNotices, useNotice, type NoticeSpec } from '@/lib/notices'
import { messageForUser } from '@/lib/userFacingError'
import { useSshLinkProblems, useSshMachineIds } from '../hooks/useSshLinkProblems'

// #6264 远程 SSH 的机器:这台电脑与它之间只走 SSH(product spec「两种连法，处处能用」)。
// 连不上时 ❌ 退回咕咕云,各个模块照常报「问不到」;「怎么修」只在这一处说 —— 横幅位上的一条常驻提示
// (卡里是与远端终端上那张 SSH 提问卡片同一副内容):
//  · 要人回答(密码 / 口令 / 新主机指纹)才连得上:❌ 自己出面;人在用到那台机器的地方点了「登录」,提问浮在这张卡片里;
//  · 版本太旧:这台电脑当场替它更新(照 VS Code Remote-SSH),卡片说「正在更新」,升完自动连上、卡片收起;
//    没更新成就说没成,句子里一段「重试」;老到没法自动更新的,给出在那台机器上重装的那一行命令;
//  · 指纹变了 / 被拒绝 / 没登这个账号 / 没装:如实说(被拒绝 ❌ 当成太旧去升级 —— 升级只因为版本)。
// 后台开的连接从不自己弹问(BatchMode),所以人不点就不会被突然问密码;收起之后同一台同一种原因不再出现。
//  · 版本对不上、那台机器上有 agent 在跑(它在等空闲再换):问人「现在重启更新」,收起 = 稍后。远程隧道的机器也在这里问
//    (它的心跳报「装好了、等空闲」+ 协议太旧),可确认时走设备行的显式目标重启,只有人点的请求才不等空闲。

const BROKEN: readonly SshLinkFailure[] = ['updateFailed', 'refused', 'notRunning', 'notSignedIn', 'notInstalled']

/**
 * Red: the machine cannot be used until this is put right. Orange: the connection is held for the person to check. A
 * sign-in, or an update on its way, is no failure and keeps the machine's own icon.
 */
function tierOf(reason: SshLinkFailure): 'warning' | 'error' | undefined {
  if (reason === 'hostKeyChanged') return 'warning'
  return BROKEN.includes(reason) ? 'error' : undefined
}

export function SshLinkSignIn() {
  const { t } = useTranslation('settings')
  const { devices } = useDevicesStore()
  const { toast } = useToast()
  const problems = useSshLinkProblems()
  const [prompts, setPrompts] = useState<ReadonlyMap<string, SshPrompt>>(() => new Map())

  useEffect(() => subscribeSshUpgradeEvents(event => {
    if (event.phase !== 'unconfirmed') return
    toast(t('devices.update.restartUnconfirmed', {
      name: devices.find(device => device.device_id === event.deviceId)?.label ?? event.deviceId,
      version: event.reportedVersion ?? t('devices.versionUnknown'),
    }), 'info')
  }), [devices, t, toast])
  useEffect(() => subscribeSshSignInPrompts(({ deviceId, prompt }) => {
    setPrompts(previous => {
      const next = new Map(previous)
      if (prompt) next.set(deviceId, prompt)
      else next.delete(deviceId)
      return next
    })
  }), [])

  return <>{devices.map(machine => <MachineNotice key={machine.device_id} machine={machine}
    problem={problems.get(machine.device_id) ?? null} linkRead={problems.has(machine.device_id)} prompt={prompts.get(machine.device_id) ?? null} />)}</>
}

/**
 * What `useNotice` hears while the card says nothing: `null` (over) once there is no reason on something actually read —
 * this machine's link, or (not reached over SSH) its heartbeat — else `undefined`.
 */
function useAbsentNotice(machine: Device, linkRead: boolean, reason: SshLinkFailure | null): null | undefined {
  const sshMachines = useSshMachineIds()
  if (reason || !sshMachines) return undefined
  return (sshMachines.has(machine.device_id) ? linkRead : machine.is_online) ? null : undefined
}

function MachineNotice({ machine, problem, linkRead, prompt }: { machine: Device; problem: SshLinkFailure | null; linkRead: boolean; prompt: SshPrompt | null }) {
  const { t } = useTranslation('settings')
  const { translate } = useSessionMessages()
  const { toast } = useToast()
  const [dismissed, setDismissed] = useState<SshLinkFailure | null>(null)
  const [answered, setAnswered] = useState<string | null>(null)
  const [confirmRestart, setConfirmRestart] = useState<{ busyAgents: number | null | undefined } | null>(null)
  const ssh = isSshMachine(machine.device_id)
  const update = machine.capabilities.server_update
  const tunnelWaiting = !ssh && machine.is_online && update?.state === 'ready'
    && serverMachineNotices(machine.capabilities).some(notice => notice.kind === 'server-too-old')
  const reason = prompt ? 'signInRequired' : sshLinkNoticeReason(reportedSshUpdate(machine, problem)) ?? (tunnelWaiting ? 'waitingIdle' : null)
  const absent = useAbsentNotice(machine, linkRead, reason)
  const inPlace = useSshStatusShown(machine.device_id, reason)
  const promptTarget = useSshPromptTarget(machine.device_id)
  const asking = !!prompt
  useEffect(() => asking ? markSshAsking(machine.device_id) : undefined, [asking, machine.device_id])
  const pendingRestart = reason === 'waitingIdle' || reason === 'confirmationRequired'
  if (confirmRestart && !pendingRestart) setConfirmRestart(null)
  if (dismissed !== null && dismissed !== reason) setDismissed(null)
  const shown = reason && (prompt || reason !== dismissed)
    ? { deviceId: machine.device_id, name: machine.label, reason } : null
  const renderQuestion = () => prompt && <SshPromptCard
    prompt={prompt}
    pending={answered === prompt.id}
    variant={promptTarget ? 'inline' : 'floating'}
    cancellable
    onAnswer={(value, extra) => {
      if (value !== null) setAnswered(prompt.id)
      answerSshSignInPrompt({ deviceId: machine.device_id, promptId: prompt.id, value, ...(extra?.installKey ? { installKey: true } : {}) })
    }}
  />
  const question = renderQuestion()
  const inlineTarget = question && promptTarget
  useNotice(`ssh-link:${machine.device_id}`, shown && !inlineTarget ? card(shown) : absent)
  return inlineTarget ? createPortal(question, inlineTarget) : null

  function card(shown: SshLinkNotice): NoticeSpec {
    const confirmableUpdate = !ssh && update?.state === 'ready' && canRestartServerUpdate(update, machine.capabilities) ? update : null

    const dismiss = () => setDismissed(shown.reason)
    const askRestart = () => {
      const question = { busyAgents: null }
      setConfirmRestart(question)
      void readServerVersionSwitchBusyAgents(shown.deviceId).then(busyAgents => {
        setConfirmRestart(current => current === question ? { ...question, busyAgents } : current)
      })
    }
    // Keep the SSH upgrader; restartable cloud targets use the device row's explicit confirmation.
    const restartNow = async () => {
      const deviceId = shown.deviceId
      setConfirmRestart(null)
      const failed = (error?: unknown) => toast(t('devices.update.restartFailed', { name: shown.name }), 'error', error ? messageForUser(error) : undefined)
      try {
        let requested: boolean
        if (isSshMachine(deviceId)) requested = await requestSshServerUpgrade(deviceId, { force: true, now: true })
        else if (confirmableUpdate) requested = (await restartServerVersionNow(deviceId, confirmableUpdate.version, serverSupportsConfirmedRestart(machine.capabilities))).requested
        else requested = await retryServerVersionMatch(deviceId)
        if (!requested) { failed(); return }
        setDismissed(shown.reason)
      } catch (error) { failed(error) }
    }
    // Pressed by its row in the bell, the card is off the deck and a second failure would look like the first: put it back.
    const retryUpdate = () => {
      persistentNotices.reopen(`ssh-link:${shown.deviceId}`)
      void requestSshServerUpgrade(shown.deviceId, { force: true })
    }
    const reinstall = shown.reason === 'updateFailed' ? sshReinstallCommand(shown.deviceId) : null
    const tier = question ? undefined : tierOf(shown.reason)
    const base = { ongoing: true, shownInline: inPlace && !prompt, tier, icon: tier ? undefined : <Server size={16} />,
      // Every card of a machine has its name for a title. A version match on its way (waiting, restarting, updating) is one matter.
      matter: ['outdated', 'waitingIdle', 'confirmationRequired', 'updating'].includes(shown.reason) ? 'update' : shown.reason } as const
    // ✕ only reads the card (lib/notices): cancelling a prompt is the prompt's own Cancel.
    if (question) return { ...base, title: t('devices.recovery.promptTitle', { name: shown.name }), testId: 'ssh-link-sign-in', description: question }

    const sentence = () => pendingRestart
      ? confirmRestart
        ? t(typeof confirmRestart.busyAgents === 'number' ? 'devices.update.updateNowConfirmCount' : 'devices.update.updateNowConfirm', { name: shown.name, count: confirmRestart.busyAgents ?? undefined })
        : confirmableUpdate
          ? translate('remoteHost.notice.updateReady', { device: shown.name, version: confirmableUpdate.version })
          : t(shown.reason === 'confirmationRequired' ? 'devices.link.confirmationRequired' : 'devices.link.waitingIdle', { name: shown.name })
      : typeof reinstall === 'string' ? t('devices.link.reinstall', { name: shown.name })
        : t(shown.reason === 'hostKeyChanged' ? 'devices.recovery.hostKeyChanged.body' : `devices.link.${shown.reason}`, { name: shown.name })
    const said = sentence()
    const more = reinstall ? typeof reinstall === 'string' ? <div className="pt-1"><CommandBlock command={reinstall} testId="ssh-link-reinstall-command" /></div> : <MissingDownloadSite /> : undefined
    const recover = ['hostKeyChanged', 'notSignedIn', 'notInstalled', 'notRunning', 'refused'].includes(shown.reason)
    // 版本对不上、那台机器在等 agent 空闲:「现在」先当面确认一次,所以铃铛那一行只把卡片放回来(onCard)。
    const action = (): NoticeSpec['action'] => pendingRestart
      ? confirmRestart
        ? { label: t('devices.link.confirmRestart'), onClick: () => void restartNow(), busy: confirmRestart.busyAgents === null, onCard: true, testId: 'ssh-link-update-confirm-now' }
        : { label: t('devices.link.updateNow'), onClick: askRestart, onCard: true, testId: 'ssh-link-update-now' }
      : recover ? { label: shown.reason === 'hostKeyChanged' ? t('devices.recovery.hostKeyChanged.action') : translate('remoteHost.ssh.settings'), onClick: () => { dismiss(); openDeviceRecovery(shown.deviceId) }, testId: 'ssh-link-recover' }
        : shown.reason === 'updateFailed' && !reinstall ? { label: t('devices.link.retryUpdate'), onClick: retryUpdate, testId: 'ssh-link-upgrade-retry' }
          : undefined
    return {
      ...base,
      title: shown.name,
      description: <>{said}{more}</>,
      bell: { name: shown.name, what: said },
      waiting: shown.reason === 'updating',
      testId: pendingRestart ? confirmRestart ? 'ssh-link-update-confirm' : 'ssh-link-update-ask' : 'ssh-link-sign-in',
      action: action(),
      cancel: confirmRestart ? { label: t('devices.cancel'), onClick: () => setConfirmRestart(null), testId: 'ssh-link-update-cancel' } : undefined,
    }
  }
}
