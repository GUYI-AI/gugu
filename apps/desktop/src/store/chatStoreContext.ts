import { createContext } from 'react'
import type { ChatStoreHandle } from './chatContext'

/** Apart from chatContext.ts so the test setup can give a tree without a provider something to read. */
export const ChatContext = createContext<ChatStoreHandle | null>(null)
