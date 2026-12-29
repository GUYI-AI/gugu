import { createContext } from 'react'
import type { SelectStore } from '../lib/selectStore'
import type { ContactsContextValue } from './contactsContext'

/** Apart from contactsContext.ts so the test setup can give a tree without a provider something to read. */
export const ContactsContext = createContext<ContactsContextValue | null>(null)

/** 通讯录的读取句柄(@@@select-store):只订阅一格。 */
export const ContactsHandleContext = createContext<SelectStore<ContactsContextValue> | null>(null)
