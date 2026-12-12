import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseWidgetMessage, type WidgetMessage } from '@gugu/core/shared/ui/widgetModels'
import type { MessageReferenceTarget } from '@gugu/session-shared/markdown/dialect'
import { chatService } from '../chat'
import { chatDb } from '../supabase'

/** What reading an original takes: the message's id, its chat and its body. Nothing else of the row changes the read. */
export type WidgetOriginMessage = Pick<MessageItem, 'id' | 'chat_id' | 'content'>
interface RegisteredWidget extends Pick<WidgetMessage, 'app' | 'view' | 'text'> {
  id: string
  chat_id: string
  message_id: string
  data: Record<string, unknown> | null
  created_by: string | null
}

async function registeredWidgetBy(column: 'id' | 'message_id', value: string, signal: AbortSignal): Promise<RegisteredWidget | null> {
  const { data, error }: PostgrestSingleResponse<RegisteredWidget | null> = await chatDb.from('widgets')
    .select('id,chat_id,message_id,app,view,text,data,created_by').eq(column, value).abortSignal(signal).maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

export type ResolvedWidget = { id: string; widget: WidgetMessage; senderId: string | null }

/** A widget row's view: its own spec, the original body's height. */
function resolvedOf(row: RegisteredWidget, parsed: WidgetMessage): ResolvedWidget {
  return { id: row.id, senderId: row.created_by, widget: { v: 2, app: row.app, view: row.view, text: row.text, wid: row.id,
    ...(row.data ? { data: row.data } : {}), ...(parsed.height !== undefined ? { height: parsed.height } : {}) } }
}

/** An original as the registry binds it (by its message); one it does not know is shown as text only. */
export async function widgetForOriginal(message: WidgetOriginMessage, signal: AbortSignal): Promise<ResolvedWidget | null> {
  const parsed = parseWidgetMessage(message.content)
  const row = parsed ? await registeredWidgetBy('message_id', message.id, signal) : null
  return parsed && row ? resolvedOf(row, parsed) : null
}

export type MessageReferenceRead =
  | { status: 'unreadable' }
  | { status: 'retracted'; widget: boolean }
  | { status: 'readable'; message: MessageItem; widget?: ResolvedWidget }

/** Both navigation and cards read as the viewing account, including cold references. */
export async function readMessageReference(target: MessageReferenceTarget, userId: string, signal: AbortSignal): Promise<MessageReferenceRead> {
  if (target.kind === 'message') {
    const message = await chatService.getMessageById(target.messageId, userId, signal)
    if (!message || message.chat_id !== target.chatId) return { status: 'unreadable' }
    if (message.retracted_at) return { status: 'retracted', widget: message.content_type === 'widget' }
    // An ordinary message has no widget, while a widget original requires a registry entry.
    const widget = message.content_type === 'widget' ? await widgetForOriginal(message, signal) : undefined
    return widget === null ? { status: 'unreadable' } : { status: 'readable', message, ...(widget && { widget }) }
  }
  const row = await registeredWidgetBy('id', target.widgetId, signal)
  if (!row) {
    const { data, error }: PostgrestSingleResponse<Array<{ is_retracted?: unknown }> | null> = await chatDb.rpc('widget_origin', { p_widget_id: target.widgetId }).abortSignal(signal)
    if (error) throw new Error(error.message)
    return data?.[0]?.is_retracted ? { status: 'retracted', widget: true } : { status: 'unreadable' }
  }
  const message = await chatService.getMessageById(row.message_id, userId, signal)
  if (!message || message.chat_id !== row.chat_id || message.content_type !== 'widget') return { status: 'unreadable' }
  if (message.retracted_at) return { status: 'retracted', widget: true }
  const parsed = parseWidgetMessage(message.content)
  if (!parsed) return { status: 'unreadable' }
  return { status: 'readable', message, widget: resolvedOf(row, parsed) }
}

/** A chat's pinned widgets the reader can see, newest first: its floating window shows the newest one (or one opened). */
export async function pinnedWidgetIds(chatId: string, signal: AbortSignal): Promise<string[]> {
  const { data, error }: PostgrestSingleResponse<Array<{ id: string }>> = await chatDb.from('widgets')
    .select('id').eq('chat_id', chatId).eq('pinned', true).order('created_at', { ascending: false }).limit(20).abortSignal(signal)
  if (error) throw new Error(error.message)
  return data.map(row => row.id)
}
