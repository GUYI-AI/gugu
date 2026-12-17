import { lazy } from 'react'
import { setPhoneHostLoader } from '../lib/phoneHost'
import { setPreviewViews } from './preview-view-ports'

// The entry chooses the views. Keep their host actions and message lists out of the triggers' module trees.
const AppPeek = lazy(() => import('./appSlot/AppPeek').then(({ AppPeek }) => ({ default: AppPeek })))
const ChatPreviewCard = lazy(() => import('./ChatPreviewCard').then(({ ChatPreviewCard }) => ({ default: ChatPreviewCard })))

export function wireSharedPreviewViews(): void {
  setPreviewViews({ appPeek: AppPeek, chatPreview: ChatPreviewCard })
}

export function wireMainRendererViews(): void {
  setPhoneHostLoader(() => import('./appSlot/phoneAppHost'))
  wireSharedPreviewViews()
}
