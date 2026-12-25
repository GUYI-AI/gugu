import type { ComponentProps, FormEventHandler, ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Sheet } from './Sheet'
import './ask.css'

type AskProps = {
  /** Text, or the element that carries the title (a Dialog.Title with `gg-askbox-title`, a person's heading). */
  title: ReactNode
  /** The sentence, the field, the choices. Absent = the title says it all. */
  children?: ReactNode
  /** A preference said beside the buttons (不再询问). */
  aside?: ReactNode
  /** The last one is the answer the dialog is for. */
  actions: ReactNode
  /** Three answers of the same weight: one under another instead of a row. */
  stacked?: boolean
  /** Given: the whole is a form, submitted by its last button. */
  onSubmit?: FormEventHandler<HTMLFormElement>
}

/**
 * @@@ask — a small dialog that asks one thing (confirm, rename, a note). One width, one padding, one title, one row of
 * buttons; on a phone a card at the bottom edge with the buttons sharing its width. The look is ask.css alone.
 * Inside a Sheet use AskSheet; a registered modal (modal-registry, size xs) renders Ask as its only child.
 */
export function Ask({ title, children, aside, actions, stacked, onSubmit }: AskProps) {
  const content = <>
    {typeof title === 'string' ? <h2 className="gg-askbox-title">{title}</h2> : title}
    {children ? <div className="gg-askbox-body">{children}</div> : null}
    <div className="gg-askbox-actions" data-slot="dialog-footer">
      {aside ? <div className="gg-askbox-aside">{aside}</div> : null}
      <div className="gg-askbox-buttons" data-stacked={stacked || undefined}>{actions}</div>
    </div>
  </>
  return onSubmit ? <form className="gg-askbox" onSubmit={onSubmit}>{content}</form> : <div className="gg-askbox">{content}</div>
}

type AskSheetProps = AskProps & Omit<ComponentProps<typeof Sheet>, 'title' | 'children' | 'dimNested' | 'desktopWidth' | 'mobileFitContent' | 'fullScreenMobile'>

/** Ask in the shell's own dialog. */
export function AskSheet({ title, children, aside, actions, stacked, onSubmit, ariaLabel, ...sheet }: AskSheetProps) {
  return <Sheet desktopWidth="400px" mobileFitContent dimNested="soft" ariaLabel={ariaLabel ?? (typeof title === 'string' ? title : undefined)} {...sheet}>
    <Ask title={title} aside={aside} actions={actions} stacked={stacked} onSubmit={onSubmit}>{children}</Ask>
  </Sheet>
}

/** A second paragraph of an ask, or its failure. */
export function AskText({ tone, className, ...props }: ComponentProps<'div'> & { tone?: 'fg' | 'warn' | 'danger' }) {
  return <div data-tone={tone} className={cn('gg-askbox-text', className)} {...(tone === 'danger' ? { role: 'alert' } : {})} {...props} />
}
