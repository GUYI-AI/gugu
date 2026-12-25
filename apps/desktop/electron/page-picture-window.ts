/**
 * @@@page-pictures-in-window - Accounts in their own processes: a page is drawn in a hidden window, and an account process
 * can open none. It asks the window for the picture of an html-render page, of an App's card and of gugu's look
 * (`html_preview`, `guide_read apps/ui`), over the link the two have (server/window-calls.ts).
 *
 * Which chat files a card may read is the asking session's to say: the window puts each such question in its answer, and
 * the account process answers it with its next call.
 */
import { randomUUID } from 'node:crypto'
import type { AppPicture } from '../src/session/shared/extensions/app-picture'
import type { CardPreviewRequest, HtmlPreviewRequest, HtmlPreviewResult } from './mcp/gugu-html-preview-tool'

export const PAGE_PICTURE_WINDOW_CALL = 'pagePicture'

type Scope = { chatId: string; itemId: string }
export type CheckScope = (chatId: string, itemId: string) => Promise<Scope>
type Ask =
  | { op: 'look' }
  | { op: 'draw'; id: string; request: HtmlPreviewRequest | CardPreviewRequest; agentId?: string }
  | { op: 'scope'; id: string; scope?: Scope; error?: string }
  | { op: 'stop'; id: string }
type Said = { result: HtmlPreviewResult } | { scope: Scope }

export interface PagePictures {
  look(): Promise<AppPicture>
  html(request: HtmlPreviewRequest, signal: AbortSignal): Promise<HtmlPreviewResult>
  card(request: CardPreviewRequest, agentId: string, signal: AbortSignal, checkScope: CheckScope): Promise<HtmlPreviewResult>
}

/** The account process's end. */
export function pagePicturesInWindow(call: (ask: Ask) => Promise<unknown>): PagePictures {
  const draw = async (request: HtmlPreviewRequest | CardPreviewRequest, signal: AbortSignal, card?: { agentId: string; checkScope: CheckScope }) => {
    signal.throwIfAborted()
    const id = randomUUID()
    const stop = () => { void call({ op: 'stop', id }).catch(() => undefined) }
    signal.addEventListener('abort', stop, { once: true })
    try {
      let said = await call({ op: 'draw', id, request, ...(card ? { agentId: card.agentId } : {}) }) as Said
      while (!('result' in said)) {
        const { chatId, itemId } = said.scope
        const answer = await card!.checkScope(chatId, itemId).then((scope) => ({ scope }), (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
        signal.throwIfAborted()
        said = await call({ op: 'scope', id, ...answer }) as Said
      }
      return said.result
    } catch (error) {
      // Whatever ended it here, nobody comes for the picture any more.
      stop()
      throw error
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
  return {
    look: () => call({ op: 'look' }) as Promise<AppPicture>,
    html: (request, signal) => draw(request, signal),
    card: (request, agentId, signal, checkScope) => draw(request, signal, { agentId, checkScope }),
  }
}

type Drawing = {
  account: string
  controller: AbortController
  /** Questions the page has asked and nobody has answered yet, the first one being put. */
  questions: Array<{ scope: Scope; answer: PromiseWithResolvers<Scope> }>
  /** The call that is waiting for what comes next. */
  waiting: PromiseWithResolvers<Said> | null
  result: Promise<HtmlPreviewResult>
}

/**
 * The window's end. `account` is the one its link names. A picture is often done before a file's question is answered: it
 * is kept for the call that brings the answer, and goes when it is handed over, stopped, or its account's link is lost.
 */
export function createPagePictureAnswer(pictures: PagePictures) {
  const drawings = new Map<string, Drawing>()
  const end = (id: string, drawing: Drawing) => {
    drawings.delete(id)
    drawing.controller.abort()
  }
  const next = async (id: string, drawing: Drawing): Promise<Said> => {
    drawing.waiting = Promise.withResolvers<Said>()
    if (drawing.questions.length) drawing.waiting.resolve({ scope: drawing.questions[0]!.scope })
    let asked = false
    try {
      const said = await Promise.race([drawing.waiting.promise, drawing.result.then((result) => ({ result }))])
      asked = 'scope' in said
      return said
    } finally {
      if (!asked) drawings.delete(id)
    }
  }
  const accountGone = (account: string): void => {
    for (const [id, drawing] of drawings) if (drawing.account === account) end(id, drawing)
  }
  const answer = async (params: unknown, account: string): Promise<unknown> => {
    const ask = params as Ask
    if (ask.op === 'look') return pictures.look()
    if (ask.op === 'draw') {
      const controller = new AbortController()
      const questions: Drawing['questions'] = []
      const drawing: Drawing = { account, controller, questions, waiting: null, result: Promise.resolve(null as never) }
      const checkScope: CheckScope = (chatId, itemId) => {
        const question = { scope: { chatId, itemId }, answer: Promise.withResolvers<Scope>() }
        if (questions.push(question) === 1) drawing.waiting?.resolve({ scope: question.scope })
        return question.answer.promise
      }
      drawing.result = 'card' in ask.request ? pictures.card(ask.request, ask.agentId ?? '', controller.signal, checkScope) : pictures.html(ask.request, controller.signal)
      // A picture that is done asks nothing more: the next call takes it.
      const done = () => { questions.length = 0 }
      void drawing.result.then(done, done)
      drawings.set(ask.id, drawing)
      return next(ask.id, drawing)
    }
    const drawing = drawings.get(ask.id)
    if (!drawing || drawing.account !== account) {
      if (ask.op === 'stop') return null
      throw new Error('This picture is not being drawn')
    }
    if (ask.op === 'stop') {
      end(ask.id, drawing)
      return null
    }
    const question = drawing.questions.shift()
    if (ask.scope) question?.answer.resolve(ask.scope)
    else question?.answer.reject(new Error(ask.error ?? 'Not allowed'))
    return next(ask.id, drawing)
  }
  return { answer, accountGone }
}
