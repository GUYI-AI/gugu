import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'

/** A path of this computer, and what its menu can do with it. `open`: the programs it opens in are offered. */
export type LocalFile = { kind: 'local'; path: string; open?: boolean; reveal?: () => void }

/** The file a menu is about: a chat's (by where its bytes come from) or this computer's (by its path). */
export type FileTarget = AttachmentSource | LocalFile
