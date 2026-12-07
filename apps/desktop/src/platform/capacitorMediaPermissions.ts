import { registerPlugin, type PermissionState } from '@capacitor/core'

type MediaPermission = 'microphone' | 'camera'

/** Permission only: neither checking nor requesting opens the microphone or the camera. */
export const nativeMediaPermissions = registerPlugin<{
  checkPermissions(): Promise<Record<MediaPermission, PermissionState>>
  requestPermissions(options: { permissions: [MediaPermission] }): Promise<Record<MediaPermission, PermissionState>>
}>('GuguMediaPermissions')
