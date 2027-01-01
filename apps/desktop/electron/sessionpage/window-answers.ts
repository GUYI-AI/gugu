/** What this window answers its own account's process, but for the two the host makes itself (ssh-machines-host.ts). */
import { answerAppIconCall } from '@main/core/apps/app-icon'
import { rendererAnswers } from '@main/core/apps/app-bridge-relay'
import { answerAppSurfaceRequest, answerAppWindow, answerPageLink } from '@main/core/apps/app-link-answers'
import { answerAppLink } from '@main/core/apps/app-link-events'
import { answerNotificationWindow } from '@main/core/apps/app-notification-window'
import { answerTaskPageLeaseRequest } from '@main/core/apps/task-page-lease-answers'
import { answerTaskPageRequest } from '@main/core/apps/task-page-window'
import { answerComputerPageRequest } from '@main/core/browser/computer-tabs'
import { answerPictureEncoderRequest, endPictureEncoding } from '@main/core/app-pages/picture-encoder-window'
import { answerResourceReadings, stopResourceReadings } from '@main/core/resource-monitor/window-readings'
import { takeBack } from '@main/core/lent-to-account'
import { answerMarkPicture, answerScaleImage } from '../imagePreview'
import { answerPasswordWindowCall, passwordAccountProcessLost } from '../password-vault/beta-host'
import type { WindowAnswers } from '../server/window-capabilities'

export const windowAnswers: Omit<WindowAnswers, 'deviceActions' | 'pagePicture'> = {
  ...rendererAnswers,
  appNotification: { answer: answerNotificationWindow, gone: null },
  appLink: { answer: answerAppLink, gone: null },
  appBridge: { answer: answerPageLink, gone: null },
  appPage: { answer: answerAppWindow, gone: null },
  // These four lend something to the account (lent-to-account.ts); one call takes all of it back, a second finds nothing.
  computerPage: { answer: answerComputerPageRequest, gone: takeBack },
  taskPage: { answer: answerTaskPageRequest, gone: takeBack },
  taskPageLease: { answer: answerTaskPageLeaseRequest, gone: takeBack },
  appSurface: { answer: answerAppSurfaceRequest, gone: takeBack },
  appIcon: { answer: answerAppIconCall, gone: null },
  pictureEncoder: { answer: answerPictureEncoderRequest, gone: endPictureEncoding },
  scaleImage: { answer: answerScaleImage, gone: null },
  markPicture: { answer: answerMarkPicture, gone: null },
  resourceReadings: { answer: answerResourceReadings, gone: stopResourceReadings },
  password: { answer: answerPasswordWindowCall, gone: passwordAccountProcessLost },
}
