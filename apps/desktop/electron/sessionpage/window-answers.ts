/** What this window answers its own account's process, but for the two the host makes itself (ssh-machines-host.ts). */
import { answerAppIconCall } from '@main/core/apps/app-icon'
import { rendererAnswers } from '@main/core/apps/app-bridge-relay'
import { answerAppLink } from '@main/core/apps/app-link-events'
import { answerNotificationWindow } from '@main/core/apps/app-notification-window'
import { answerPageLink } from '@main/core/apps/app-page-link'
import { answerAppSurfaceRequest } from '@main/core/apps/app-surface-window'
import { answerAppWindow } from '@main/core/apps/app-window'
import { answerTaskPageRequest } from '@main/core/apps/task-page-window'
import { answerComputerPageRequest } from '@main/core/browser/computer-tabs'
import { takeBack } from '@main/core/lent-to-account'
import { answerScaleImage } from '../imagePreview'
import { answerPasswordWindowCall, passwordAccountProcessLost } from '../password-vault/beta-host'
import type { WindowAnswers } from '../server/window-capabilities'

export const windowAnswers: Omit<WindowAnswers, 'deviceActions' | 'pagePicture'> = {
  ...rendererAnswers,
  appNotification: { answer: answerNotificationWindow, gone: null },
  appLink: { answer: answerAppLink, gone: null },
  appBridge: { answer: answerPageLink, gone: null },
  appPage: { answer: answerAppWindow, gone: null },
  // These three lend something to the account (lent-to-account.ts); one call takes all of it back, a second finds nothing.
  computerPage: { answer: answerComputerPageRequest, gone: takeBack },
  taskPage: { answer: answerTaskPageRequest, gone: takeBack },
  appSurface: { answer: answerAppSurfaceRequest, gone: takeBack },
  appIcon: { answer: answerAppIconCall, gone: null },
  scaleImage: { answer: answerScaleImage, gone: null },
  password: { answer: answerPasswordWindowCall, gone: passwordAccountProcessLost },
}
