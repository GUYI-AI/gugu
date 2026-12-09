import { i18n } from '@/i18n'
import { followLink } from '@/lib/guguLinks'
import { conversationLink } from '@gugu/core/shared/ui/guguLink'
import { messageForUser } from '@/lib/userFacingError'
import './catalog'
import './product-tour.css'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GROUP_BUILD_STEPS, GROUP_INSIDE_STEPS, saveGroupTourState, useGroupTourState, type GroupBuildStep, type GroupInsideStep, type GroupTourState } from '../../lib/groupTour'
import { rendererLogger } from '../../lib/log'
import { useSampleProjectWaiting } from '../../lib/sampleProject'
import { dismissNotice, notify } from '../../lib/notices'
import { setTourOnScreen, useSidebarChatSignals, useSidebarChatView } from '../../lib/sidebarChatsBridge'
import { openGroupMemberPicker } from '../../lib/uiEvents'
import { findGroupBuildTarget, findGroupInsideTarget } from './groupTourTargets'
import { Spotlight, TourSteps } from './ProductTour'
import { TourBubble } from './TourBubble'
import { placed, useElementTarget, type TourPlacement } from './tourTargets'

const log = rendererLogger('group-tour')
const DONE_NOTICE = 'group-tour-done'

const BUILD_PLACEMENT: Record<GroupBuildStep, TourPlacement> = {
  menu: { side: 'right', align: 'start' },
  name: { side: 'right', align: 'center' },
  members: { side: 'top', align: 'end' },
}
const INSIDE_PLACEMENT: Record<GroupInsideStep, TourPlacement> = {
  agent: { side: 'right', align: 'start' },
  mention: { side: 'top', align: 'start' },
  topic: { side: 'bottom', align: 'end' },
  details: { side: 'bottom', align: 'center' },
}

/** 「帮助与导览 → 群导览」:每点一次换一个 `at`。 */
export type GroupTourRequest = { at: number }
type Running = { kind: 'build' } | { kind: 'inside'; chatId: string }

/**
 * 群引导(lib/groupTour)。首次引导走完以后才挂上(FirstRunGate),所以不会和功能栏导览同时出。
 * - 屏幕上是一个群、进群那段还没出过 → 进群四步。
 * - 屏幕上不是群、建群那段还没出过、示例群也不在列表里等着 → 建群三步(出来就记下,只自动出这一次);建好落到新群里,接着进群四步。
 *   示例群还在:它就是这个人的第一个群(发一句就变成真的群),建群那段等它 —— ❌ 遮罩盖住示例那一行,点不到。
 * - 「群导览」:在群里就重走进群四步;不在群里先去最近的那个群再走;一个群都没有,从建群走起。
 * 进度读不到时不出(❌ 当成没看过再弹一遍)。
 */
export function GroupTour({ userId, request }: { userId: string; request: GroupTourRequest | null }) {
  const reading = useGroupTourState(userId)
  const stored = reading.state === 'value' ? reading.value : null
  const signals = useSidebarChatSignals()
  const { focusedChatId } = useSidebarChatView()
  const focusedGroup = focusedChatId && signals?.listedGroups?.has(focusedChatId) ? focusedChatId : null
  const [running, setRunning] = useState<Running | null>(null)
  // 「群导览」点过:这一次不看记下的进度,走完 / 结束就放下。
  const [asked, setAsked] = useState<GroupTourRequest | null>(null)
  const [taken, setTaken] = useState<GroupTourRequest | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (request !== taken) {
    setTaken(request)
    if (request) { setAsked(request); setRunning(null) }
  }

  const save = (change: Partial<GroupTourState>) => {
    saveGroupTourState(userId, change).catch((cause: unknown) => {
      log.error({ error: String(cause) }, 'save group tour progress failed')
      setError(messageForUser(cause))
    })
  }

  const latestGroup = signals?.latestGroup ?? null
  const sampleWaiting = useSampleProjectWaiting(userId)
  const next = nextRunning(running, { focusedGroup, asked: !!asked, stored, sampleWaiting, latestGroup })
  if (next?.kind !== running?.kind) setRunning(next)
  useOpenLatestGroup(!!asked && !focusedGroup && running?.kind !== 'inside' ? latestGroup : null)

  useEffect(() => {
    if (!running) return
    setTourOnScreen(true)
    return () => setTourOnScreen(false)
  }, [running])

  if (running?.kind === 'inside') {
    const chatId = running.chatId
    return <GroupInsideSteps key={`${chatId}:${asked?.at ?? 0}`} error={error}
      onStep={() => { if (!stored?.insideSeen) save({ insideSeen: true }) }}
      onExit={(status) => {
        setAsked(null)
        setRunning(null)
        if (status === 'done') showDoneNotice(chatId)
      }} />
  }
  if (running?.kind === 'build') {
    return <GroupBuildSteps error={error} onShown={() => { if (!stored?.buildEnded) save({ buildEnded: true }) }} onEnd={() => {
      setAsked(null)
      setRunning(null)
      save({ buildEnded: true })
    }} />
  }
  return null
}

/** 「群导览」点在群外、手上有群:打开最近的那个群,进群四步等它到了屏幕上再出(nextRunning)。 */
function useOpenLatestGroup(chatId: string | null) {
  useEffect(() => {
    if (chatId) followLink(conversationLink(chatId))
  }, [chatId])
}

/**
 * 两段一旦开始都钉住,走完 / 结束才放下(出来那一刻已经记成看过了);建群那段建好了、落到新群里,就换成进群四步。
 * 「群导览」:在群里重走进群四步;不在群里、有群,先去最近的那个群(useOpenLatestGroup);一个群都没有,才从建群走起。
 */
function nextRunning(running: Running | null, { focusedGroup, asked, stored, sampleWaiting, latestGroup }: {
  focusedGroup: string | null
  asked: boolean
  stored: GroupTourState | null
  sampleWaiting: boolean | null
  latestGroup: string | null
}): Running | null {
  if (running?.kind === 'inside') return running
  if (focusedGroup) return asked || (stored !== null && !stored.insideSeen) ? { kind: 'inside', chatId: focusedGroup } : null
  if (running?.kind === 'build') return running
  if (asked && latestGroup) return null
  return asked || (stored !== null && !stored.buildEnded && sampleWaiting === false) ? { kind: 'build' } : null
}

/**
 * A group just opened draws its column and composer over the next frames: wait until the composer (every group has one)
 * stands still, at most this long. Its first frame is not enough: a new group's inner column (创建智能体) is still parked
 * off screen then and moves in on the next one.
 */
const INSIDE_SETTLE_MS = 2000

/**
 * 进群四步。界面上找不到的那一步不出,总数跟着少(规范 2.3,同功能栏导览):开始时等群画好(输入框在了、不再挪),再数一遍。
 */
function GroupInsideSteps({ error, onStep, onExit }: { error: string | null; onStep: () => void; onExit: (status: 'skipped' | 'done') => void }) {
  const { t } = useTranslation('productTour')
  const [steps, setSteps] = useState<readonly GroupInsideStep[] | null>(null)
  useEffect(() => {
    const since = performance.now()
    let frame = 0
    let last = ''
    const look = () => {
      const at = composerAt()
      const settled = at !== '' && at === last
      last = at
      if (!settled && performance.now() - since < INSIDE_SETTLE_MS) { frame = requestAnimationFrame(look); return }
      const found = GROUP_INSIDE_STEPS.filter((step) => findGroupInsideTarget(step))
      if (found.length) setSteps(found)
      else onExit('skipped')
    }
    frame = requestAnimationFrame(look)
    return () => cancelAnimationFrame(frame)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- counted once, when the group is on screen
  if (!steps) return null
  return <TourSteps steps={steps} start={steps[0]} useTarget={useInsideTarget}
      copy={(step) => ({ title: t(`group.inside.${step}.title`), body: t(`group.inside.${step}.body`) })}
      placement={(step) => INSIDE_PLACEMENT[step]} testIdPrefix="group-tour-inside" error={error}
      onStep={onStep} onExit={(_, status) => onExit(status)} />
}

/** Where the group's composer is drawn this frame; '' while it is not there yet. */
function composerAt(): string {
  const box = findGroupInsideTarget('mention')?.element.getBoundingClientRect()
  return box ? `${box.left},${box.top},${box.width},${box.height}` : ''
}

function useInsideTarget(step: GroupInsideStep) {
  return useElementTarget(step, () => findGroupInsideTarget(step))
}

/**
 * 建群三步:只有「结束引导」,点真按钮才往下走(界面换了,目标跟着换)。每一步换一张卡(`key`):新的一层画在当时开着的弹窗之后,
 * 弹窗不把它当成外面的点击关掉自己。焦点留在界面上(群名框要直接打字),❌ 抢到卡片上。
 */
function GroupBuildSteps({ error, onShown, onEnd }: { error: string | null; onShown: () => void; onEnd: () => void }) {
  const { t } = useTranslation('productTour')
  const { target, rect } = useElementTarget('group-build', findGroupBuildTarget)
  const shown = !!target && !!rect
  useEffect(() => { if (shown) onShown() }, [shown]) // eslint-disable-line react-hooks/exhaustive-deps -- once it is on screen
  if (!target || !rect) return null
  const { step } = target
  return <div key={step} className="contents">
    <Spotlight rect={rect} reach={target.reach?.getBoundingClientRect()} />
    <TourBubble anchor={target.element} anchorRect={target.getRect ? rect : undefined} {...placed(BUILD_PLACEMENT[step])} collisionPadding={12} positionerClassName="product-tour-positioner"
      initialFocus={false} finalFocus={false}
      testId={`group-tour-build-step-${step}`} buttonTestIdPrefix="group-tour-build"
      current={GROUP_BUILD_STEPS.indexOf(step) + 1} total={GROUP_BUILD_STEPS.length}
      title={t(`group.build.${step}.title`)} body={t(`group.build.${step}.body`)} error={error}
      onSkip={onEnd} />
  </div>
}

/** 走完:完成提示进右上角那一叠常驻卡。「以后再说」/ × 收起;「拉人进群」打开这个群的添加成员。 */
function showDoneNotice(chatId: string) {
  const t = i18n.getFixedT(null, 'productTour')
  // The card stays up: its words are read when it is drawn, so a language switch redraws them.
  notify({
    key: DONE_NOTICE, tier: 'success', ongoing: true,
    title: () => t('group.doneTitle'), description: () => t('group.doneBody'),
    action: { label: () => t('group.addMembers'), onClick: () => { openGroupMemberPicker(chatId); dismissNotice(DONE_NOTICE) } },
  })
}
