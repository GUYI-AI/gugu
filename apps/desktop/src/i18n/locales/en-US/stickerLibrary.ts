export default {
  restore: { missing: 'This sticker is no longer recoverable.', expired: 'The 7-day recovery period ended.', conflict: 'This sticker changed. Refresh the list.', full: 'Your library is full.', duplicate: 'This image is already in your library.' },
  batchSaved: 'Saved {{count}}', batchDuplicate: 'Already saved {{count}}', batchFailed: 'Failed to save {{count}}.', batchSeparator: ', ',
  batchLimit: 'Choose up to 60 images at a time.',
  moveFirst: 'Move to front', addSticker: 'Add sticker', rename: 'Rename', delete: 'Delete', menu: 'Sticker options',
  saved: 'Saved to stickers', alreadySaved: 'Already in your stickers', deleted: 'Sticker deleted',
  undo: 'Undo', deleteUndone: 'Sticker restored', undone: 'Save undone', sendNow: 'Send {{name}}',
  emptyResults: 'No matching stickers', retry: 'Refresh library',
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
