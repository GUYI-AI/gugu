import { createContext, useContext, type ReactNode, type MutableRefObject } from 'react'
import type { ChatComposer, PromptEditorRef } from '@gugu/session-ui/react/components'
import type { DraftAttachmentReplace } from '../chat/useDraftAttachmentPreview'

/**
 * `thread.aui.tsx` 的 `ThreadComposer` 给宿主留的插槽。
 *
 * 为什么要加这么一层：orca 手机端把「模型 / 权限档」做成**输入框操作行里的一个胶囊**
 * （`MobileNativeChatComposer` 的 actionRow 里就摆着 `MobileNativeChatSessionOptionPickers`），
 * 官方 assistant-ui 的输入框这一带没有插槽。
 *
 * 与其把宿主自己的东西直接编进官方源码，不如留一个 context，官方那份只多几行：
 *   · `inline` → 操作行里，和发送键同一排（会话选项胶囊）
 *   · `stop`   → 远端在跑时，发送键位置换成停止键（照桌面端 ChatComposer）
 *
 * ❌ 「Agent 在干活」不再占输入框上方一整行：页头状态词已经说了同一件事，
 *    那一行只是把停止键托着，而停止键本就该在输入框里（owner 2026-09-24 真机）。
 */
type ComposerStop = { onStop: () => void; stopping: boolean }
/** The phone tray's scope (a draft), and whether its keys work now. */
type PhoneTraySlot = { scope: string; enabled: boolean; controls?: ReactNode }

type Slots = { editorApiRef?: MutableRefObject<PromptEditorRef | null>; inline: ReactNode; inputHeader: ReactNode; placeholder: string | null; stop: ComposerStop | null; phoneTray: PhoneTraySlot | null; replaceAttachment?: DraftAttachmentReplace; composer?: typeof ChatComposer; beforeSubmit?: () => boolean; longPasteAsFile?: boolean }

const ComposerSlotsContext = createContext<Slots>({ inline: null, inputHeader: null, placeholder: null, stop: null, phoneTray: null })

export function ComposerExtrasProvider({
  children,
  extras,
  inputHeader = null,
  placeholder = null,
  stop = null,
  editorApiRef,
  phoneTray = null,
  replaceAttachment,
  composer,
  beforeSubmit,
  longPasteAsFile,
}: {
  children: ReactNode
  editorApiRef?: MutableRefObject<PromptEditorRef | null>
  /** 操作行里的东西，和发送键同排。 */
  extras: ReactNode
  inputHeader?: ReactNode
  /**
   * 输入框占位文字。官方那份从 copy.ts 取「回复…」—— 对着一条已存在的会话是对的；
   * 新建页上还没有可回复的东西，同一句就成了误导（人会以为进错了会话）。宿主给了就用宿主的。
   */
  placeholder?: string | null
  /**
   * 远端那一轮正在跑、能停。给了就在**输入框为空时**把发送键换成停止键；一旦打了字又换回发送键 ——
   * 机器端在跑时 `send` 是排队，手机没有「回车发送」，发送键不能被停止键永久顶掉。
   * ❌ 不借官方的 isRunning/onCancel：那会锁输入框（发送在途与 agent 运行是两份不同的事实）。
   */
  stop?: ComposerStop | null
  /** The phone composer's one tray (expressions, photos, camera, file), as in every chat. */
  phoneTray?: PhoneTraySlot | null
  replaceAttachment?: DraftAttachmentReplace
  composer?: typeof ChatComposer
  /** Returning false leaves the composer and its attachments exactly as they are. */
  beforeSubmit?: () => boolean
  /** ChatComposer's: false for an agent that opens no file. */
  longPasteAsFile?: boolean
}) {
  return (
    <ComposerSlotsContext.Provider value={{ inline: extras, inputHeader, placeholder, stop, phoneTray, editorApiRef, replaceAttachment, composer, beforeSubmit, longPasteAsFile }}>
      {children}
    </ComposerSlotsContext.Provider>
  )
}

export function useComposerPhoneTray() {
  return useContext(ComposerSlotsContext).phoneTray
}

/** 宿主指定的占位文字；没给就 null，官方那份退回 copy.ts 的默认。 */
export function useComposerPlaceholder(): string | null {
  return useContext(ComposerSlotsContext).placeholder
}

/** 宿主给的停止能力；没给就 null，操作行照官方原样。 */
export function useComposerStop(): ComposerStop | null {
  return useContext(ComposerSlotsContext).stop
}

/** 操作行插槽；宿主没塞就什么都不画。 */
export function ComposerExtras() {
  return <>{useContext(ComposerSlotsContext).inline}</>
}

export function ComposerInputHeader() {
  return <>{useContext(ComposerSlotsContext).inputHeader}</>
}

export function useComposerEditorRef() { return useContext(ComposerSlotsContext).editorApiRef }
export function useComposerAttachmentReplace() { return useContext(ComposerSlotsContext).replaceAttachment }
export function useComposerComponent() { return useContext(ComposerSlotsContext).composer }

export function useComposerBeforeSubmit() { return useContext(ComposerSlotsContext).beforeSubmit }
export function useComposerLongPasteAsFile() { return useContext(ComposerSlotsContext).longPasteAsFile }
