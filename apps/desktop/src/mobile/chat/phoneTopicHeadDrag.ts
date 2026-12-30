import { createContext, type HTMLAttributes } from 'react'

/** Spread on the head of a topic's drawer: a finger pulls the drawer down by it (PhoneChatLayers, usePhoneDrawerDrag). */
export type PhoneTopicHeadDrag = Pick<HTMLAttributes<HTMLElement>, 'onPointerDown' | 'onClickCapture'>

/** null: the topic is not in a drawer. */
export const PhoneTopicHeadDragContext = createContext<PhoneTopicHeadDrag | null>(null)
