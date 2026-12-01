import { phoneApps } from './phoneApps'

export function refused(code: string, message: string): never {
  throw Object.assign(new Error(message), { code })
}

type PhoneAppDataMethod = 'callProgram' | 'readData' | 'listData' | 'writeData'

/** In a chat, the App's data folder is the phone's own. Session calls are routed by the frame host. */
export function answerPhoneAppData(method: PhoneAppDataMethod, extensionId: string, args: Record<string, unknown>) {
  switch (method) {
    case 'callProgram':
      return refused('invalid', 'Not available on the phone: callProgram (a phone runs no program; a page in a session calls its computer\'s)')
    case 'readData':
      return phoneApps.data.read(extensionId, typeof args.path === 'string' ? args.path : '')
    case 'listData':
      return phoneApps.data.list(extensionId, typeof args.path === 'string' ? args.path : '.')
    case 'writeData':
      if (typeof args.content !== 'string') refused('invalid', 'content must be a string')
      return phoneApps.data.write(extensionId, typeof args.path === 'string' ? args.path : '', args.content)
  }
}
