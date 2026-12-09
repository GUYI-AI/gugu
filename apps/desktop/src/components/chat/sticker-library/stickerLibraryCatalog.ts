import { registerLocaleNamespace } from '@/i18n/runtime'

const english = {
  moveFirst: 'Move to front', addSticker: 'Add sticker', rename: 'Rename', delete: 'Delete', menu: 'Sticker options',
  saved: 'Saved to stickers', alreadySaved: 'Already in your stickers', deleted: 'Sticker deleted',
  undo: 'Undo', deleteUndone: 'Sticker restored', undone: 'Save undone', sendNow: 'Send {{name}}',
  empty: 'No stickers yet', emptyResults: 'No matching stickers', retry: 'Refresh library',
  statuses: {
    busy: 'Other images are being prepared. Try again shortly.',
    animated: 'This animation cannot be saved. Shorten or resize it, or export a still PNG.',
    format: 'Unsupported or unreadable image', size: 'Image exceeds the size limit', pixels: 'Image exceeds the pixel limit',
  },
  faults: {
    revoked: 'Your current account cannot access this library. Check your sign-in.',
    offline: 'Could not reach your library. No new changes have been confirmed.',
    requiresMigration: 'This server needs the sticker-library migration. Your existing files have not been changed.',
    invalidResponse: 'The server returned unexpected library data.',
    uncertain: 'Change not confirmed. Refresh the library before trying again.',
    sourceChanged: 'The original changed or is no longer available to copy. Reopen it to continue.',
    gone: 'This sticker is no longer in your library. Refresh to see the current list.',
  },
  mutations: {
    ok: 'Saved', conflict: 'This was changed on another device. Reload it before editing again.',
    missing: 'This item no longer exists. Refresh your library.', invalid: 'The name, tags or collection was rejected.',
    full: 'The library limit was reached.', nameTaken: 'A collection with this name already exists.',
  },
}
const chinese = {
  moveFirst: '移到最前', addSticker: '添加表情包', rename: '改名', delete: '删除', menu: '表情包选项',
  saved: '已存为表情包', alreadySaved: '已在表情包中', deleted: '已删除表情包',
  undo: '撤销', deleteUndone: '已恢复表情包', undone: '已撤销保存', sendNow: '发送{{name}}',
  empty: '还没有表情包', emptyResults: '没有匹配的表情包', retry: '刷新图库',
  statuses: {
    busy: '正在处理其他图片，请稍后重试。',
    animated: '无法保存此动图。请裁短、缩小，或导出为静态 PNG。',
    format: '图片格式不支持或内容无法读取', size: '图片超过大小限制', pixels: '图片超过像素限制',
  },
  faults: {
    revoked: '当前账号无权访问图库，请检查登录状态。',
    offline: '无法连接图库，未确认任何新变化。',
    requiresMigration: '服务器需要安装图库迁移。已有文件未发生更改。',
    invalidResponse: '服务器返回了无法读取的图库数据。',
    uncertain: '更改结果未确认，请刷新图库再试。',
    sourceChanged: '原图已变更或不再允许复制，请重新打开原图。',
    gone: '该表情已不在图库里，请刷新重试。',
  },
  mutations: {
    ok: '已保存', conflict: '内容已在其他设备修改，请刷新后再编辑。',
    missing: '该条目已不存在，请刷新图库。', invalid: '名称、标签或收藏夹不符合要求。',
    full: '已达图库容量上限。', nameTaken: '已有同名收藏夹。',
  },
} satisfies typeof english
registerLocaleNamespace('stickerLibrary', { 'en-US': english, 'zh-CN': chinese })
