import type { DeviceActionResult } from '@gugu/core/shared/deviceActions'

/**
 * #7290 `app_install { device }` from another machine of the owner's (`fromDevice`), as this machine's App action: a part of
 * their folder's package, sent over the device channel (`package_part`); then that package, installed here as a folder
 * (`package_upload` + `package_digest` → `install_folder_package`, only from the bytes of that digest); or a card, by its
 * message.
 */
export function appInstallFrom(fromDevice: string, action: Record<string, unknown>): Record<string, unknown> {
  const { package_part: part, package_upload: upload, package_digest: digest, action: _app, device: _device, ...rest } = action
  if (part !== undefined) return { ...(part as Record<string, unknown>), action: 'receive_package_part', from_device: fromDevice }
  if (upload !== undefined || digest !== undefined) return { ...rest, action: 'install_folder_package', from_device: fromDevice, upload_id: upload, digest }
  return { ...action, action: 'install_attachment' }
}

/**
 * 设备动作结果里的图(截图、剪贴板里的图)在 data.pictures:提到顶层 `pictures`,交给 MCP 那层变成图片块给 agent 看
 * (withPictures),❌ 让 base64 以文字进上下文。
 */
export function hoistDevicePictures(result: DeviceActionResult): unknown {
  if (!result.ok || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) return result
  const { pictures, ...data } = result.data as { pictures?: unknown }
  if (!Array.isArray(pictures) || pictures.length === 0) return result
  return { ...result, data, pictures }
}
