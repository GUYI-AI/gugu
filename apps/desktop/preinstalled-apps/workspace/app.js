import { markdownLiteral } from './markdown-literal.js'
import { bindPreviewMathCopy, lineNumberSelection, previewSelectionLines, previewSelectionText } from './selection-lines.js'
/* global gugu */ // window.gugu: the platform runtime puts it on the page before this module runs.
// 文件 (code: workspace) — the built-in App for chat and computer files: the file list, a
// markdown source editor with a preview, and JSON files as editable text. Several people and agents edit the same
// file at once.
//
// Built only on the public App API (the App platform's L3 runtime interface):
// gugu.getContext / onContextChanged, gugu.files.*, gugu.bind.codemirror, gugu.codemirror(), gugu.markdown(),
// presence, showMessage, openBrowserTab, clipboard and dispatch. It is the acceptance test of that API: anything it could not do
// through it is reported, not worked around.
//
// Where it runs is read from the context, never assumed: with a chat it shows that chat's
// workspace; with a file (ctx.file) it opens the file it was handed; with neither there is nothing to show.

import { findIn, placeOf, plainWords, relocate, spanOf } from './lines.js'
import { INSERT_BLOCKS, isFrontmatter, listInsertion, moveBlock, previewBlock, sourceBlocks, turnBlockChanges } from './blocks.js'
import { HARD_MAX_BYTES, bufferAnchors, firstBytes, sourceFile } from './source-file.js'
import { mountOutline } from './outline.js'
import { rulesMessageZh } from './rules-messages.js'
import { KINDS, SORTS, compareNames, fitTools, comparer, defaultView, fileUnavailable, keepable, keptAs, kindOf, matches, rangeOf, sectionOf, sizeOf, timeLeft, unavailableState, wantsThumb } from './list.js'

const $ = (id) => document.getElementById(id)
// The block handle moves into the scroller of the block it marks (placeBlockHandle), which a new document or preview
// render may empty: keep the element itself, not its id.
const blockControls = $('block-controls'), blockHandle = $('block-handle')

const STRINGS = {
  zh: {
    metadataSeparator: '，',
    folder: '文件',
    title: '{folder}',
    filter: '按文件名筛选',
    clearFilter: '清空',
    new: '新建',
    newDoc: '新建文档',
    newName: '新文档.md',
    showAppData: '显示隐藏文件',
    hideAppData: '不显示隐藏文件',
    newFolder: '新建文件夹',
    newFolderName: '新建文件夹',
    newFile: '新建文件',
    invalidName: '这个名字不能用',
    copyContent: '复制内容',
    copyPath: '复制路径',
    copyRelativePath: '复制相对路径',
    tooLargeToCopy: '文件太大，不能复制内容',
    openIn: '打开方式',
    openTerminal: '在此文件夹开终端',
    symlink: '符号链接',
    savedSkipped: '已保存 {name}，有 {n} 个链接没存：{names}',
    forwardTooLarge: '{name} 没转发出去：一次最多转发 512 MB，可以先下载。',
    forwardChanging: '{name} 没转发出去：它正在被改动，等它写完再转发。',
    confirmRemoveCopy: '永久删除「{name}」？',
    uploading: '正在上传 {name}，{done}/{total}，{speed}/s',
    uploaded: '已上传 {name}',
    downloading: '正在下载 {name}，{done}/{total}，{speed}/s',
    saved: '已下载 {name}',
    replaceAsk: '「{name}」已存在',
    replaceAll: '替换同名文件',
    skipAll: '跳过同名文件',
    attachments: '附件',
    machineOf: '{owner} 的机器',
    storedOnMine: '保存在 {machine} 上，有人打开时才上传。按你在「设置 › 文件存储」里的设置。',
    storedOnOther: '保存在 {owner} 的机器上，有人打开时才上传。按 {owner} 的文件存储设置。',
    up: '上一级',
    move: '移动到…',
    moveTitle: '把「{name}」移到',
    here: '（现在在这里）',
    cancel: '取消',
    items: '{n} 项',
    confirmRemoveFolder: '删除它和里面的 {n} 项',
    confirmRemoveFolderAll: '删除它和里面的全部内容',
    nameTaken: '这个文件夹里已经有「{name}」了',
    alreadyThere: '「{name}」已经有了，新传的这份叫「{new}」。',
    keepBoth: '两个都留',
    keepRemainingBoth: '其余保留两份',
    replaceOld: '替换原来的',
    dropNew: '不要新传的',
    done: '好',
    workingCopy: '电脑文件',
    workingCopyShort: '电脑',
    chatFolder: '聊天文件',
    folderRules: '文件夹规则…',
    rulesTitle: '文件夹规则',
    rulesHint: '规定这个文件夹里哪些事不能做。规则只拒绝、不放行，对所有人生效（包括群主和智能体）；已有的文件不受影响。',
    rulesReadOnly: '群主和管理员可以修改。',
    rulesExample: '# 例：合同文件夹里只放「20261204-标题.pdf」，放进去就不能删\nmatch "/合同/**" {\n  deny create, rename if kind != "folder" && !name.matches(r"^[0-9]{8}-.+\\.pdf$") : "合同文件名写成 20261204-标题.pdf"\n  deny delete\n}',
    rulesSave: '保存',
    rulesSaved: '文件夹规则已保存',
    rulesSyntax: '第 {line} 行第 {column} 列：{message}',
    rulesChanged: '别人刚改过这份规则，还没保存。关掉再打开可以看到最新的。',
    ruleDenied: '文件夹规则不允许：{said}（规则第 {line} 行）',
    rulesSee: '查看规则',
    rulesMoved: '规则在这之后改过，下面是现在的规则。',
    chatFolderShort: '聊天',
    sendToChat: '发到群里',
    noWorkspace: '这里没有文件。在聊天或任务里打开「文件」，或者从聊天里的文件「用文件打开」。',
    noFiles: '这里还没有文件。',
    folderEmpty: '这个文件夹还是空的。',
    taskHomeNote: '没选文件夹的智能体都在这个文件夹工作',
    folderMachineOffline: '{machine} 现在离线，上线后才能看这个文件夹。',
    folderGone: '这个文件夹在 {machine} 上找不到了。',
    taskHomeEmptyDetail: '没选文件夹的智能体都在这个文件夹工作，智能体写的文件会出现在这里。',
    listing: '正在读取…',
    noMatch: '没有文件名含「{q}」的文件。',
    denied: '这个应用没有读取{folder}的权限。',
    openWith: '用其他应用打开',
    openNewTab: '新页签',
    anotherApp: '其他应用…',
    copy: '复制',
    back: '文件',
    backToConversation: '返回对话',
    openBeside: '在旁边',
    more: '更多',
    downloadOnly: '这个文件在这里只能下载，不能在这里看和改。',
    documentSnapshot: '此服务器未启用协同编辑，文档以只读方式打开。',
    storedTextReadOnly: '这个文件按原样存着，在这里只能看，不能改。',
    remove: '删除',
    confirmRemove: '确认删除',
    rename: '改名',
    online: '已连上',
    offline: '离线：改动会在回线后补上',
    gone: '这个文件不在了：被删掉了，或者你已经不在这个对话里。',
    readOnly: '只读',
    liveSync: '实时同步',
    notApplied: '未应用',
    applying: '正在应用…',
    readOnlyFile: '只读：这个文件不能改。要改，创建一个可写副本。',
    writableCopy: '创建可写副本',
    notUtf8ReadOnly: '这个文件不是 UTF-8 编码，在这里只能看，不能改。',
    previewCut: '全文较大，预览只显示前 {size}，请在源码里看全文。',
    deletedHere: '这个文件已经被删除了。正文还在，保存一下就重新建出来。',
    saveFailed: '{name} 没有保存：{e}',
    saveHeld: '{name} 在连不上的时候被别处改过，这次没有自动保存。两边的改动都合在这里，看过后再保存。',
    machineUnreachable: '此刻连不上「{machine}」。',
    notNow: '咕咕暂时没能完成这一步，请稍后再试。',
    noLiveDocuments: '这套咕咕没有运行文档服务，文档在这里打不开。',
    machineOutdated: '「{machine}」上的咕咕版本太旧，升级后才能用。',
    folderNotLive: '「{machine}」上的咕咕版本太旧，升级后才能实时看到这里的变化。',
    tooLarge: '这个文件有 {size}，打开可能很慢。',
    grewTooLarge: '这个文件在外面变大了（{size}），这里没有读进来；现在保存会盖掉外面的内容。',
    openAnyway: '仍然打开',
    openingFile: '正在打开…',
    openingLong: '正在打开 {name}（{size}）…',
    openingProgress: '正在打开 {name}：{done} / {total}',
    retry: '重试',
    // The editor's own words (its find box), by the English it asks for.
    codePhrases: { Find: '查找', Replace: '替换为', next: '下一处', previous: '上一处', all: '全部选中', 'match case': '区分大小写', regexp: '正则', 'by word': '整词', replace: '替换', 'replace all': '全部替换', close: '关闭', 'Go to line': '跳到行', go: '跳转' },
    overHardMax: '这个文件有 {size}，超过了这里能打开的上限（100 MB），可以下载或用别的程序打开。',
    edit: '编辑',
    split: '对照',
    preview: '阅读',
    outline: '提纲',
    bold: '加粗',
    italic: '斜体',
    code: '代码',
    link: '链接',
    insertBelow: '在这一段下面插入',
    insertTable: '表格',
    insertImage: '图片…',
    insertFile: '文件…',
    blockActions: '这一块的操作',
    turnInto: '转换为',
    duplicateBlock: '复制一份',
    moveBlockUp: '上移',
    moveBlockDown: '下移',
    deleteBlock: '删除',
    copyBlockLink: '复制这一块的链接',
    insertHeading: '标题',
    insertList: '列表',
    insertTodo: '待办',
    insertQuote: '引用块',
    insertCode: '代码块',
    insertDivider: '分割线',
    insertReloaded: '文档已重新载入，请重新选择插入位置。',
    emptyTitle: '这份文档还是空的',
    emptyHint: '直接开始写，或者请智能体起个草稿',
    emptyWrite: '开始写',
    emptyDraft: '请智能体起草',
    emptyAsk: '帮我起草这份文档，内容：',
    apply: '应用',
    discard: '放弃',
    jsonInvalid: '不是合法的 JSON：{e}',
    jsonNotObject: 'JSON 文件的最外层必须是对象 {…}',
    jsonRemote: '别人刚改了这个文件。应用时只写你改过的键。',
    copied: '已复制',
    cite: '引用',
    line: '第 {first} 行',
    lines: '第 {first}–{last} 行',
    placeMoved: '引用的那几行挪到了{lines}',
    placeGone: '引用的那几行之后改过了：这里是它们原来的位置',
    findGone: '没找到“{words}”',
    failed: '出错了：{e}',
    you: '你',
    justNow: '刚刚',
    upload: '上传',
    uploadTooLarge: '文件太大：{e}',
    download: '下载',
    forward: '转发',
    forwardReading: '正在读取 {name}，{done}/{total}，{speed}/s',
    forwardFailed: '{name} 没转发出去：{e}',
    createdBy: '{who} {time}创建',
    editedBy: '{who} {time}编辑',
    editedAt: '编辑于 {time}',
    agent: '智能体',
    system: '系统',
    sources: '来源消息',
    source: '第 {n} 条',
    sourceGone: '这条消息不在这个对话里了。',
    kind_all: '全部',
    kind_docs: '文档',
    kind_media: '图片和视频',
    kind_other: '其他',
    kinds: '按类型',
    sort: '排序',
    createMenu: '新建',
    searchMenu: '搜索',
    sort_recent: '最近',
    sort_name: '名称',
    sort_size: '大小',
    folders: '文件夹',
    files: '文件',
    today: '今天',
    showMore: '再显示 {n} 条',
    showMoreUnknown: '再显示更多',
    yesterday: '昨天',
    week: '过去 7 天',
    earlier: '更早',
    noKind: '这里没有这一类的文件。',
    leftDays: '临时保留 {n} 天',
    leftHours: '临时保留 {n} 小时',
    leftMinutes: '临时保留 {n} 分钟',
    clearsAt: '{time} 清除云端副本',
    expired: '已过期',
    deleted: '已删除',
    unavailable: '暂不可用',
    unavailableReason: '暂时无法读取，可以联系上传的人',
    d_status: '状态',
    cloudDeleted: '云端已删除，可以让上传的人重新发',
    expiredAt: '{time} 到期，云端副本已清除',
    keepTemporary: '临时',
    keepPermanent: '持续保存',
    keepTip: '临时：到期清除云端副本，期限按上传者在「设置 › 文件存储」里的设置，从改的这一刻算起。持续保存：不按时间删除；没人打开的大文件会从云端清掉，规则见「设置 › 文件存储」。',
    keepNotMine: '只有上传这份文件的人能改它保留多久。',
    keepNone: '这份文件没有云端副本。',
    showInChat: '在聊天中定位',
    copyLink: '复制链接',
    linkCopied: '链接已复制',
    views: '显示方式',
    view_list: '列表',
    view_grid: '网格',
    filter_who: '上传者',
    filter_where: '存放',
    filter_keep: '保留方式',
    anyone: '全部',
    cloud: '云端',
    keep_temporary: '临时',
    keep_kept: '持续保存',
    keep_soon: '7 天内清除',
    clearFilters: '清除筛选',
    filtered: '已筛选',
    noFiltered: '没有符合条件的文件。',
    details: '详情',
    open: '打开',
    close: '关闭',
    col_name: '名称',
    col_when: '修改时间',
    col_size: '大小',
    d_size: '大小',
    d_by: '上传',
    d_created: '创建',
    d_edited: '改动',
    d_where: '位置',
    d_stored: '存放',
    d_keep: '保留',
    noCopy: '没有云端副本',
    machineOnline: '在线',
    machineOffline: '离线',
    pick: '选择',
    pickAll: '全选',
    pickDone: '完成',
    picked: '已选 {n} 项',
    pickCancel: '取消选择',
    pickForward: '转发',
    pickDownload: '下载',
    pickTemporary: '设为临时',
    pickPermanent: '设为持续保存',
    pickLocate: '在聊天中定位',
    pickLocateAt: '{i}/{n}',
    pickPrev: '上一条',
    pickNext: '下一条',
    savedFiles: '已保存 {n} 个文件。',
    keptFiles: '已改 {n} 个。',
    skippedNotMine: '{n} 个不是你上传的，没改。',
    skippedNoCopy: '{n} 个没有云端副本，没改。',
    noSources: '选中的文件都不是从聊天里来的。',
  },
  en: {
    metadataSeparator: ', ',
    folder: 'Files',
    title: '{folder}',
    filter: 'Filter by name',
    clearFilter: 'Clear',
    new: 'New',
    newDoc: 'New document',
    newName: 'Untitled.md',
    showAppData: 'Show hidden files',
    hideAppData: 'Hide hidden files',
    newFolder: 'New folder',
    newFolderName: 'New folder',
    newFile: 'New file',
    invalidName: 'That name cannot be used',
    copyContent: 'Copy contents',
    copyPath: 'Copy path',
    copyRelativePath: 'Copy relative path',
    tooLargeToCopy: 'Too large to copy its contents',
    openIn: 'Open in',
    openTerminal: 'Open terminal here',
    symlink: 'Symbolic link',
    savedSkipped: 'Saved {name}; {n} links left out: {names}',
    savedSkipped_one: 'Saved {name}; {n} link left out: {names}',
    forwardTooLarge: "{name} wasn't forwarded: at most 512 MB go at once. Download it instead.",
    forwardChanging: "{name} wasn't forwarded: it is being changed. Forward it once it settles.",
    confirmRemoveCopy: 'Permanently delete "{name}"?',
    uploading: 'Uploading {name}, {done}/{total}, {speed}/s',
    uploaded: 'Uploaded {name}',
    downloading: 'Downloading {name}, {done}/{total}, {speed}/s',
    saved: 'Downloaded {name}',
    replaceAsk: '"{name}" already exists',
    replaceAll: 'Replace files of the same name',
    skipAll: 'Skip files of the same name',
    attachments: 'Attachments',
    machineOf: '{owner}’s machine',
    storedOnMine: 'Kept on {machine}; uploaded only when someone opens it. Follows your Settings › File storage.',
    storedOnOther: 'Kept on {owner}’s machine; uploaded only when someone opens it. Follows {owner}’s file storage settings.',
    up: 'Up',
    move: 'Move to…',
    moveTitle: 'Move “{name}” to',
    here: '(here now)',
    cancel: 'Cancel',
    items: '{n} items',
    items_one: '{n} item',
    confirmRemoveFolder: 'Delete it and its {n} items',
    confirmRemoveFolder_one: 'Delete it and its {n} item',
    confirmRemoveFolderAll: 'Delete it and everything in it',
    nameTaken: '“{name}” is already in this folder',
    alreadyThere: '“{name}” was already here: the new one is “{new}”.',
    keepBoth: 'Keep both',
    keepRemainingBoth: 'Keep both for the remaining files',
    replaceOld: 'Replace the old one',
    dropNew: 'Drop the new one',
    done: 'OK',
    workingCopy: 'Computer files',
    workingCopyShort: 'Computer',
    chatFolder: 'Chat files',
    folderRules: 'Folder rules…',
    rulesTitle: 'Folder rules',
    rulesHint: 'What may not be done in this folder. Rules only refuse, and they apply to everyone (the owner and agents too); files already here are left as they are.',
    rulesReadOnly: 'The owner and admins can change them.',
    rulesExample: '# Example: only "20261204-title.pdf" goes into contracts, and stays\nmatch "/contracts/**" {\n  deny create, rename if kind != "folder" && !name.matches(r"^[0-9]{8}-.+\\.pdf$") : "Name contracts 20261204-title.pdf"\n  deny delete\n}',
    rulesSave: 'Save',
    rulesSaved: 'Folder rules saved',
    rulesSyntax: 'Line {line}, column {column}: {message}',
    rulesChanged: 'Someone else just changed these rules; yours are not saved. Close and open again to see the latest.',
    ruleDenied: 'A folder rule does not allow this: {said} (rule line {line})',
    rulesSee: 'See the rules',
    rulesMoved: 'The rules were changed since; these are the rules now.',
    chatFolderShort: 'Chat',
    sendToChat: 'Send to chat',
    noWorkspace: 'There are no files here. Open Files in a chat or task, or use it to open a file from a chat.',
    noFiles: 'No files here yet.',
    folderEmpty: 'This folder is empty.',
    taskHomeNote: 'Agents without a folder work in this folder',
    folderMachineOffline: '{machine} is offline. This folder can be read once it is back.',
    folderGone: 'This folder is no longer on {machine}.',
    taskHomeEmptyDetail: 'Agents without a folder work in this folder; what their agents write shows up here.',
    listing: 'Loading…',
    noMatch: 'No file name contains “{q}”.',
    denied: 'This App may not read this folder.',
    openWith: 'Open with another App',
    openNewTab: 'New tab',
    anotherApp: 'Another App…',
    copy: 'Copy',
    back: 'Files',
    backToConversation: 'Back to conversation',
    openBeside: 'Beside',
    more: 'More',
    downloadOnly: 'This file can only be downloaded here; it cannot be shown or changed here.',
    documentSnapshot: 'This document is read-only because collaborative editing is off on this server.',
    storedTextReadOnly: 'This file is kept as it was stored: you can read it here, not change it.',
    remove: 'Delete',
    confirmRemove: 'Confirm delete',
    rename: 'Rename',
    online: 'Connected',
    offline: 'Offline: changes catch up when back online',
    gone: 'This file is gone: it was deleted, or you are no longer in this chat.',
    readOnly: 'Read-only',
    liveSync: 'Live sync',
    notApplied: 'Not applied',
    applying: 'Applying…',
    readOnlyFile: 'Read-only: this file cannot be changed. To change it, make a writable copy.',
    writableCopy: 'Make a writable copy',
    notUtf8ReadOnly: 'This file is not UTF-8: you can read it here, not change it.',
    previewCut: 'This file is large: the preview shows its first {size}. Read the whole file in its source.',
    deletedHere: 'This file has been deleted. Its text is still here: saving makes the file again.',
    saveFailed: '{name} was not saved: {e}',
    saveHeld: '{name} changed elsewhere while it could not be reached, so it was not saved automatically. Both changes are merged here: look them over, then save.',
    machineUnreachable: "{machine} can't be reached right now.",
    notNow: "Gugu couldn't take this step just now. Try again in a moment.",
    noLiveDocuments: "This Gugu installation doesn't run the document service, so documents can't be opened here.",
    machineOutdated: 'Gugu on {machine} is too old. Update it to use this file.',
    folderNotLive: 'Gugu on {machine} is too old to show changes here as they happen. Update it to see them live.',
    tooLarge: 'This file is {size}: opening it may be slow.',
    grewTooLarge: 'This file grew to {size} outside and was not read in. Saving now writes over what is there.',
    openAnyway: 'Open anyway',
    openingFile: 'Opening…',
    openingLong: 'Opening {name} ({size})…',
    openingProgress: 'Opening {name}: {done} of {total}',
    retry: 'Retry',
    // The editor's own words (its find box), by the English it asks for.
    codePhrases: { Find: 'Find', Replace: 'Replace with', next: 'Next', previous: 'Previous', all: 'Select all', 'match case': 'Match case', regexp: 'Regex', 'by word': 'Word', replace: 'Replace', 'replace all': 'Replace all', close: 'Close', 'Go to line': 'Go to line', go: 'Go' },
    overHardMax: 'This file is {size}, over the 100 MB that can be opened here. Download it, or open it in another program.',
    edit: 'Edit',
    split: 'Side by side',
    preview: 'Read',
    outline: 'Outline',
    bold: 'Bold',
    italic: 'Italic',
    code: 'Code',
    link: 'Link',
    insertBelow: 'Insert below this paragraph',
    insertTable: 'Table',
    insertImage: 'Image…',
    insertFile: 'File…',
    blockActions: 'Block actions',
    turnInto: 'Turn into',
    duplicateBlock: 'Duplicate',
    moveBlockUp: 'Move up',
    moveBlockDown: 'Move down',
    deleteBlock: 'Delete',
    copyBlockLink: 'Copy link to block',
    insertHeading: 'Heading',
    insertList: 'List',
    insertTodo: 'To-do',
    insertQuote: 'Quote',
    insertCode: 'Code block',
    insertDivider: 'Divider',
    insertReloaded: 'The document was reloaded. Choose an insertion point again.',
    emptyTitle: 'This document is empty',
    emptyHint: 'Start writing, or ask an agent for a draft',
    emptyWrite: 'Start writing',
    emptyDraft: 'Ask an agent',
    emptyAsk: 'Draft this document for me: ',
    apply: 'Apply',
    discard: 'Discard',
    jsonInvalid: 'Not valid JSON: {e}',
    jsonNotObject: 'A JSON file must hold an object {…} at the top',
    jsonRemote: 'Someone just changed this file. Applying writes only the keys you changed.',
    copied: 'Copied',
    cite: 'Cite',
    line: 'Line {first}',
    lines: 'Lines {first}–{last}',
    placeMoved: 'The cited lines moved: {lines}',
    placeGone: 'The cited lines changed since: this is where they were',
    findGone: 'Not found: “{words}”',
    failed: 'Something went wrong: {e}',
    you: 'You',
    justNow: 'just now',
    upload: 'Upload',
    uploadTooLarge: 'File too large: {e}',
    download: 'Download',
    forward: 'Forward',
    forwardReading: 'Reading {name}, {done}/{total}, {speed}/s',
    forwardFailed: "{name} wasn't forwarded: {e}",
    createdBy: 'Created by {who} {time}',
    editedBy: 'Edited by {who} {time}',
    editedAt: 'Edited {time}',
    agent: 'agent',
    system: 'System',
    sources: 'Source messages',
    source: '#{n}',
    sourceGone: 'That message is no longer in this chat.',
    kind_all: 'All',
    kind_docs: 'Docs',
    kind_media: 'Images & videos',
    kind_other: 'Other',
    kinds: 'By kind',
    sort: 'Sort',
    createMenu: 'New',
    searchMenu: 'Search',
    sort_recent: 'Recent',
    sort_name: 'Name',
    sort_size: 'Size',
    folders: 'Folders',
    files: 'Files',
    today: 'Today',
    showMore: 'Show {n} more',
    showMoreUnknown: 'Show more',
    yesterday: 'Yesterday',
    week: 'Past 7 days',
    earlier: 'Earlier',
    noKind: 'No files of this kind here.',
    leftDays: 'Temporary for {n}d',
    leftHours: 'Temporary for {n}h',
    leftMinutes: 'Temporary for {n}m',
    clearsAt: 'Cloud copy cleared {time}',
    expired: 'Expired',
    deleted: 'Deleted',
    unavailable: 'Unavailable',
    unavailableReason: 'Temporarily unreadable. Contact the uploader.',
    d_status: 'Status',
    cloudDeleted: 'The cloud copy was deleted. Ask the uploader to send it again.',
    expiredAt: 'Expired {time}: the cloud copy was cleared',
    keepTemporary: 'Temporary',
    keepPermanent: 'Kept',
    keepTip: 'Temporary: the cloud copy is cleared after the uploader\'s period in Settings › File storage, counted from now. Kept: not deleted on a schedule; large files nobody opens are cleared from the cloud, see Settings › File storage.',
    keepNotMine: 'Only the person who uploaded this file can change how long it is kept.',
    keepNone: 'This file has no cloud copy.',
    showInChat: 'Show in chat',
    copyLink: 'Copy link',
    linkCopied: 'Link copied',
    views: 'View',
    view_list: 'List',
    view_grid: 'Grid',
    filter_who: 'Uploaded by',
    filter_where: 'Kept on',
    filter_keep: 'Keep',
    anyone: 'Any',
    cloud: 'Cloud',
    keep_temporary: 'Temporary',
    keep_kept: 'Kept',
    keep_soon: 'Cleared within 7 days',
    clearFilters: 'Clear filters',
    filtered: 'Filtered',
    noFiltered: 'No file matches these filters.',
    details: 'Details',
    open: 'Open',
    close: 'Close',
    col_name: 'Name',
    col_when: 'Modified',
    col_size: 'Size',
    d_size: 'Size',
    d_by: 'Uploaded',
    d_created: 'Created',
    d_edited: 'Changed',
    d_where: 'Location',
    d_stored: 'Kept on',
    d_keep: 'Keep',
    noCopy: 'No cloud copy',
    machineOnline: 'online',
    machineOffline: 'offline',
    pick: 'Select',
    pickAll: 'Select all',
    pickDone: 'Done',
    picked: '{n} selected',
    pickCancel: 'Clear selection',
    pickForward: 'Forward',
    pickDownload: 'Download',
    pickTemporary: 'Make temporary',
    pickPermanent: 'Keep',
    pickLocate: 'Show in chat',
    pickLocateAt: '{i}/{n}',
    pickPrev: 'Previous',
    pickNext: 'Next',
    savedFiles: '{n} files saved.',
    savedFiles_one: '{n} file saved.',
    keptFiles: '{n} changed.',
    skippedNotMine: '{n} not uploaded by you, left as they are.',
    skippedNoCopy: '{n} without a cloud copy, left as they are.',
    noSources: 'None of these files came from the chat.',
  },
}

const state = {
  terminalOffers: new Map(),
  /** Files edited whole and not shown now, by id, each as `state.current` holds one: see `leaveCurrent`. */
  parked: new Map(),
  ctx: null,
  t: stringsFor('zh'),
  entries: [],
  listError: null,
  filter: '',
  // The kind of file the list shows and its order (list.js), as this person last left them on this device.
  kind: remembered('kind', KINDS, 'all'),
  sort: remembered('sort', SORTS, 'recent'),
  // The filters (上传者 / 存放 / 保留方式), each null for any: not kept — a folder opened later shows all its files.
  filters: { who: null, where: null, keep: null },
  details: null, // the entry whose details are open
  ofKind: [], // the files of the kind picked in the list last drawn: what the filters offer to pick by
  picked: new Set(), // 多选: the ids of the files picked, on screen
  closedSections: new Set(), // the time sections (today, yesterday…) folded away, by their key
  openSections: new Set(), // the time sections shown in full, past their first SECTION_ROWS
  selecting: false, // the phone's explicit selection mode, including an empty selection
  pickFrom: null, // the file pressed last, where a Shift press's range starts
  opened: null, // the file opened last from this list: its row stays marked (aria-current) under the viewer and after it
  order: [], // the files on screen, in their order: what a range runs along
  locating: null, // 「在聊天中定位」 for a selection: { ids: message ids oldest first, at }
  showAppData: false,
  rules: null, // 「文件夹规则」 while its dialog is open: { chat, revision } as read
  rulesView: null, // its editor, made when the dialog first opens
  pickedFolder: null, // which of a group's mounted folders, where it has several
  // Which root the list shows: the conversation's folder (`chat`) or the working copy (`workspace`); null with neither here.
  root: null,
  backWanted: false, // a folder is open: the host's Back should be a folder up (holdBack)
  releaseBack: null, // the held claim's release, once it has succeeded
  folder: null, // the folder the list shows (子文件夹): a folder entry's id, null for the top
  reveal: null, // a file of that folder the host asked to show (「在群文件夹中显示」): picked and scrolled to once drawn
  listed: new Set(), // the folders whose contents are known ('' the top): both roots are read one folder at a time
  more: new Map(), // the chat folders read so far ('' the top): { last } the last row read; the rest is read when wanted
  searched: null, // a search's answer from the whole chat: { needle, entries, full } (full: there may be more)
  rootOf: null, // a working copy's root once known, for the path of the file open here: { workspace, root }
  folderWatches: new Map(), // the listed folders below the top that are heard, each by its own watch
  dragging: null, // the entry being dragged onto a folder (desktop)
  mode: 'preview', // 阅读 first (owner 10-30, folder-docs)
  current: null, // { entry, file, view, unbind, offs: [] }
  openingImage: null,
  opening: null,
  notNow: null, // the handed file's id when it did not open for a moment (`notNowFailure`): opened again as the page comes on screen
  cm: null,
  md: null,
  picks: [], // the selection: { text, lines: [first, last] | null } per range (several, with Ctrl / Cmd in the source)
  listing: null, // the list asked last, on its way: { heard: [changes said meanwhile] }
  place: null, // { query: a pill's `at`, file: the file its link names }, waiting for that file's text to be drawn
  found: null, // what a pill's place showed, until the next press: { lines: [first, last] marked or null, said: in the banner }
  menuAnchor: null, // the control whose menu is open
  menuOpened: null, // the open menu (a new one's answer is the one taken)
  menuPressed: null, // the control of the open menu, pressed
  uploading: false,
  shown: null, // the entry on screen, text/JSON or binary: what Download saves
  titled: null, // the title last given to the host (setTabTitle)
}

// A choice of this page's kept on this device (the App's own storage): the one asked for when it is still one of `choices`.
function remembered(key, choices, fallback) {
  try {
    const value = localStorage.getItem(`workspace.${key}`)
    return choices.includes(value) ? value : fallback
  } catch {
    return fallback
  }
}

function remember(key, value) {
  try {
    localStorage.setItem(`workspace.${key}`, value)
  } catch { /* a page without storage forgets */ }
}

const fmt = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''))
// A count's words: the key's `_one` form when there is one of it (English "1 item"; Chinese has no such form).
const counted = (key, values) => fmt((values.n === 1 && state.t[`${key}_one`]) || state.t[key], values)

function isZh(locale) {
  return String(locale || '').toLowerCase().startsWith('zh')
}

// One name for a chat's folder, in every chat.
function stringsFor(locale) {
  const strings = isZh(locale) ? STRINGS.zh : STRINGS.en
  const folder = strings.folder
  return Object.fromEntries(Object.entries(strings).map(([key, text]) => [key, typeof text === 'string' ? text.replaceAll('{folder}', folder) : text]))
}

function can(capability) {
  return !!state.ctx?.capabilities?.includes(capability)
}
const canRead = () => can('files:read') || can('files:read:all-machines') || can('files:write')
const canWrite = () => can('files:write')
const inWorkspace = () => state.root === 'workspace'
// A task with no project works in the folder all of them share: what that folder is gets said, it is nobody's project.
const inTaskHome = () => inWorkspace() && state.ctx?.workspace?.taskHome === true
// A folder above the working copy (`@@@above-the-copy`) is named by its absolute path on its machine: only read.
const outsideFolder = (id) => typeof id === 'string' && /^([/\\]|[A-Za-z]:[/\\])/.test(id)
// A path's folder on its machine, by its own separator; null at the top (`/`, a drive).
function parentPath(at) {
  const separator = at.includes('\\') && !at.includes('/') ? '\\' : '/'
  const trimmed = at.replace(/[/\\]+$/, '')
  const cut = trimmed.lastIndexOf(separator)
  if (cut < 0) return null
  const parent = trimmed.slice(0, cut)
  return !parent ? separator : /^[A-Za-z]:$/.test(parent) ? parent + '\\' : parent
}
// Up from the top of a working copy whose path is known: the folder it is in.
const aboveCopy = () => (inWorkspace() && copyOf()?.root ? parentPath(copyOf().root) : null)
// A project folder on another machine is only read from here.
const canWriteHere = (entry) => canWrite() && !outsideFolder(entry ? entry.id : state.folder) && (!(entry ? inCopy(entry) : inWorkspace()) || (!touchPane?.matches && !!copyOf() && copyOf().thisMachine !== false))
// A file or folder of a working copy: named by its path there, read one folder at a time.
const inCopy = (entry) => 'workspace' in entry
// A read-only file changes by a writable copy of it: a chat's file only (`files.copy`); a working copy's has none.
const copiesToChange = (entry) => !!entry.readOnly && !inCopy(entry) && canWriteHere(entry)
  && !(state.current?.entry.id === entry.id && state.current.file.readOnlyReason === 'no-live-documents')
// The roots this page has: its conversation's folder, and — in a session's tab — that session's working copy.
// A group's mounted folders (the host's `ctx.chat.folders`). One: it is the group's computer files. Several: one is picked first.
const chatFolders = (ctx = state.ctx) => ctx?.chat?.folders ?? []
// The computer's folder this page is on: a session's working copy, or the project folder of its group; none while one is to be picked.
function copyOf(ctx = state.ctx) {
  if (ctx?.workspace) return ctx.workspace
  const folders = chatFolders(ctx)
  const picked = !state.pickedFolder && folders.length === 1 ? folders[0] : folders.find((folder) => folder.workspace === state.pickedFolder)
  return picked ? { id: picked.workspace, root: picked.path, machine: picked.machine, thisMachine: picked.thisMachine === true, liveChanges: picked.thisMachine === true || picked.liveChanges !== false, ...(picked.thisMachine ? {} : { deviceLabel: picked.machine }) } : null
}
const choosesFolder = (ctx = state.ctx) => !ctx?.workspace && chatFolders(ctx).length > 1
const rootsOf = (ctx) => [ctx?.chat ? 'chat' : null, (ctx?.workspace || chatFolders(ctx).length) && (ctx.capabilities ?? []).some((c) => c.startsWith('files:')) ? 'workspace' : null].filter(Boolean)
const rootChoiceKey = (ctx) => `root.${ctx?.chat?.id ?? ctx?.workspace?.id ?? ''}`
const rootPlace = () => (inWorkspace() ? { workspace: copyOf().id } : { chat: state.ctx.chat.id })

function debounce(fn, ms) {
  let timer = null
  return () => {
    clearTimeout(timer)
    timer = setTimeout(fn, ms)
  }
}

async function editorKit() {
  state.cm ??= await gugu.codemirror()
  return state.cm
}

// The preview is gugu's own markdown rendering — the dialect, look and link rules every other surface has — not a parse
// of this App's: the editor's parser only colours the source.
async function previewKit() {
  state.md ??= await gugu.markdown()
  return state.md
}

// A Workspace page starts when its folder or file is opened. Prepare its existing reader while it awaits context.
const previewReady = previewKit().then((md) => ({ md }), (error) => ({ error }))
// The headings of the document being read, beside it (outline.js).
mountOutline($('outline'), $('preview'), $('preview-doc'))

// A leading `---` block is the file's front matter, as the preview reads it: one quiet block, not the setext heading
// lezer's markdown makes of `key: value` above the closing `---`.
function frontmatterBlock(cm) {
  return {
    defineNodes: [{ name: 'Frontmatter', block: true, style: cm.lezerHighlight.tags.meta }],
    parseBlock: [{
      name: 'Frontmatter',
      before: 'HorizontalRule',
      parse(cx, line) {
        if (cx.lineStart !== 0 || !/^---\s*$/.test(line.text)) return false
        while (cx.nextLine()) {
          if (/^---\s*$/.test(line.text)) {
            cx.nextLine()
            break
          }
        }
        cx.addElement(cx.elt('Frontmatter', 0, cx.prevLineEnd()))
        return true
      },
    }],
  }
}

// GFM (tables, strikethrough, task items), and front matter.
function markdownSupport(cm) {
  return cm.markdown({ base: cm.markdownLanguage, extensions: [frontmatterBlock(cm)] })
}

// ─── context ────────────────────────────────────────────────────────────────

// Adds, deletes and renames in this chat's workspace (§2.4: fed from workspace_changed), and in the working copy's folders
// listed here (the file panel's own pushes) — every call names its place, on whichever machine it is.
function watchHere(ctx, roots) {
  state.unwatch?.()
  const copy = copyOf(ctx)
  const watching = canRead() && !ctx.file
    ? [ctx.chat && gugu.files.onChanged({ chat: ctx.chat.id }, heardIn('chat')), copy && roots.includes('workspace') && gugu.files.onChanged({ workspace: copy.id }, heardIn('workspace'))].filter(Boolean)
    : []
  state.unwatch = watching.length ? () => watching.forEach((stop) => stop()) : null
}

const phoneChatFilePreview = (ctx = state.ctx) => Boolean(ctx?.file?.chat && ctx.viewState?.phoneChatFilePreview === true)

const phoneGroupFolderMenu = (ctx = state.ctx) => ctx?.chat?.kind === 'group' && !ctx.file && ctx.viewState?.phoneGroupFolderMenu === true

async function applyContext(ctx) {
  const previous = state.ctx
  state.ctx = ctx
  document.body.classList.toggle('phone-chat-text-preview', phoneChatFilePreview(ctx))
  document.body.classList.toggle('phone-group-folder-menu', phoneGroupFolderMenu(ctx))
  hearOpenInApps()
  hearTerminalOffers()
  const revealChanged = previous?.viewState?.reveal !== ctx.viewState?.reveal || previous?.viewState?.revealRequest !== ctx.viewState?.revealRequest
  const restored = !previous || previous.file?.id !== ctx.file?.id || previous.tabId !== ctx.tabId || previous.viewState?.folder !== ctx.viewState?.folder || revealChanged ? ctx.viewState : undefined
  // An explicit folder request selects a mount once. Layout reports must leave subsequent navigation alone.
  if (previous?.chat?.id !== ctx.chat?.id) state.pickedFolder = null
  const targetMount = restored?.root === 'workspace' && typeof restored.workspace === 'string'
  if (targetMount) {
    state.pickedFolder = restored.workspace
    state.listError = null
    hideBanner()
  }
  if (restored) {
    if (['chat', 'workspace'].includes(restored.root)) state.root = restored.root
    // The top is null. A tab kept from before `openFolderInTab` said so names it ''.
    state.folder = typeof restored.folder === 'string' ? copyFolderOf(restored.folder) || null : null
    state.filter = typeof restored.filter === 'string' ? restored.filter : ''
    if (KINDS.includes(restored.kind)) state.kind = restored.kind
    if (SORTS.includes(restored.sort)) state.sort = restored.sort
    if (restored.filters && typeof restored.filters === 'object') state.filters = restored.filters
    state.picked = new Set(Array.isArray(restored.picked) ? restored.picked.filter((id) => typeof id === 'string') : [])
    state.selecting = restored.selecting === true
    state.pickFrom = typeof restored.pickFrom === 'string' ? restored.pickFrom : null
    state.reveal = typeof restored.reveal === 'string' ? restored.reveal : null
    $('filter').value = state.filter
    $('filter-clear').hidden = !state.filter
    showSearch(!!state.filter, false)
  }
  state.t = stringsFor(ctx.locale)
  document.documentElement.lang = isZh(ctx.locale) ? 'zh-CN' : 'en'
  renderChrome()
  // The list is drawn now; a handed file once it is shown or has failed (`showDoc`, `showDocMessage`).
  if (!ctx.file) reveal()
  const roots = rootsOf(ctx)
  const inGroup = roots.length > 0
  // A page the host opened for one file (F3: its own page, bound to that file for life) shows that file only.
  document.body.classList.toggle('no-list', !inGroup || !canRead() || !!ctx.file)
  // Its machine updated to tell this one its changes (or no longer does): heard anew, the folders listed read again.
  const liveTurned = copyOf(previous)?.liveChanges !== copyOf(ctx)?.liveChanges
  if (targetMount || previous?.chat?.id !== ctx.chat?.id || copyOf(previous)?.id !== copyOf(ctx)?.id || chatFolders(previous).length !== chatFolders(ctx).length || !!previous?.file !== !!ctx.file || liveTurned) {
    // Adds, deletes and renames in this chat's workspace (§2.4: fed from workspace_changed), and in the working copy's
    // folders listed here (the file panel's own pushes) — every call names its place.
    watchHere(ctx, roots)
    for (const stop of state.folderWatches.values()) stop()
    state.folderWatches.clear()
    // Keep this chat's last choice when it is still available; a missing root falls back to the first available one.
    const shown = state.root
    const shownPlace = (c) => (shown === 'workspace' ? copyOf(c)?.id : shown === 'chat' ? c?.chat?.id : undefined)
    state.root = roots.includes(restored?.root) ? restored.root
      : shown !== null && shownPlace(previous) === shownPlace(ctx) && roots.includes(shown) ? shown
        : remembered(rootChoiceKey(ctx), roots, roots[0] ?? null)
    // The root on screen is the same place still (its conversation arrived, say): the person stays where they are.
    const stays = !targetMount && !!previous && state.root === shown && shown !== null && shownPlace(previous) === shownPlace(ctx) && !!previous.file === !!ctx.file
    if (!stays) {
      if (!restored) state.folder = null
      forgetListed()
    }
    if (stays) renderList()
    if (stays && liveTurned && inWorkspace()) for (const folder of new Set([...state.listed, state.folder ?? ''])) void listFolder(folder, true)
    if (!stays && inGroup && canRead() && !ctx.file) {
      state.showAppData = false
      await refreshList(!restored)
      if (restored && Number.isFinite(restored.scrollTop)) $('file-list').scrollTop = restored.scrollTop
      if (state.filter.trim()) findSoon()
    }
  } else {
    // The same place, more said of it (its path, its machine): the line that says where it is says so.
    renderCrumbs()
    if (restored && inWorkspace() && !ctx.file) void listDownTo(state.folder ?? '')
    else if (restored && state.root === 'chat' && !ctx.file) void refreshList()
  }
  // The host hands this page a file when it picked this App for it (真源 §2.6: a click goes to the host,
  // which picks the most specific claim; .md and plain .json are this App's). The host's header then has
  // the way back, so this page's own Back is not drawn; going back takes the file away again.
  document.body.classList.toggle('host-opened', !!ctx.file)
  if (ctx.file && state.current?.jsonApply && state.current.entry.id === ctx.file.id) {
    moveToTab(state.current, ctx.tabId)
    if (state.current.source) showSourceState(state.current)
  }
  // It opens when it is handed, not at every context change (layout and visibility reports are ones too): a file that
  // did not open stays so until its Retry, its machine coming back (`offerRetry`), or it is handed again — reopening it at
  // each report was a storm of opens. One gugu could not take just now opens again once each time the page comes on screen.
  const cameOnScreen = !!ctx.layout?.visible && !previous?.layout?.visible
  const openNow = ctx.file && (previous?.file?.id !== ctx.file.id || (cameOnScreen && state.notNow === ctx.file.id))
  if (openNow && state.current?.entry.id !== ctx.file.id && state.opening?.id !== ctx.file.id) await openHanded()
  else if (!ctx.file && previous?.file) {
    leaveCurrent()
    document.body.classList.remove('show-doc')
  }
  if (!inGroup && !ctx.file) showDocMessage(state.t.noWorkspace)
  else if (!canRead() && !ctx.file) showDocMessage(state.t.denied)
  // Layout and visibility reports change context too; they must not rebuild every row or erase a rename draft.
  if (previous && (previous.locale !== ctx.locale || !!previous.file !== !!ctx.file || previous.capabilities?.join('\0') !== ctx.capabilities?.join('\0'))) renderList()
}

function renderChrome() {
  const t = state.t
  const title = state.ctx?.file?.id && state.ctx.file.id === state.shown?.id ? state.shown.name : t.title
  document.title = title
  // The slot's header says this App's name in the person's language (it would show the manifest's 文件夹 otherwise).
  // Until a handed file is shown, no title: the host's tab keeps the file's name.
  if (state.titled !== title && (!state.ctx?.file || state.ctx.file.id === state.shown?.id)) {
    state.titled = title
    Promise.resolve(gugu.setTabTitle(title)).catch(() => {})
  }
  $('filter').placeholder = t.filter
  $('search-toggle').title = t.filter
  $('search-toggle').setAttribute('aria-label', t.filter)
  $('filter-clear').title = t.clearFilter
  $('filter-clear').setAttribute('aria-label', t.clearFilter)
  $('search-cancel').textContent = t.cancel
  const back = state.ctx?.navigation?.backToConversation ? t.backToConversation : t.back
  $('page-back-label').textContent = back
  $('page-back').title = back
  $('page-back').setAttribute('aria-label', back)
  // Nothing to go back to on screen (the conversation is beside it): no button that does nothing.
  $('page-back').hidden = !phoneChatFilePreview() && !state.ctx?.navigation?.canBack
  renderPhoneTextActions()
  $('select-files').textContent = state.selecting || state.picked.size ? t.pickDone : t.pick
  renderTools()
  $('new-label').textContent = t.new
  $('new-doc').hidden = !canWriteHere()
  $('move-cancel').textContent = t.cancel
  $('rules-title').textContent = t.rulesTitle
  $('rules-save').textContent = t.rulesSave
  $('conflicts-done').textContent = $('conflicts-done').dataset.choice === 'keep-remaining' ? t.keepRemainingBoth : $('conflicts-done').dataset.choice === 'skip' ? t.skipAll : t.done
  $('empty-upload').textContent = t.upload
  $('more').setAttribute('aria-label', t.more)
  $('more').title = t.more
  // The mode toggle is an icon; its words are its name and tooltip.
  // The pencil's words are its file's (`applyMode`): a read-only one's makes a copy.
  for (const mode of ['split', 'preview']) {
    $(`mode-${mode}`).title = t[mode]
    $(`mode-${mode}`).setAttribute('aria-label', t[mode])
  }
  labelPencil()
  blockHandle.setAttribute('aria-label', t.blockActions)
  $('outline').setAttribute('aria-label', t.outline)
  $('doc-empty-title').textContent = t.emptyTitle
  $('preview-cut').textContent = fmt(t.previewCut, { size: sizeOf(LONG_TEXT) })
  $('doc-empty-hint').textContent = t.emptyHint
  $('empty-write-label').textContent = t.emptyWrite
  $('empty-draft-label').textContent = t.emptyDraft
  $('json-apply').textContent = t.apply
  $('json-discard').textContent = t.discard
  showSyncWord()
}

// ─── list ───────────────────────────────────────────────────────────────────

// The newest list asked is the one shown (an older one back later — another chat's — is dropped); what the chat says
// while it is on its way goes over it again when it is back: the list may be from before (#7257).
// A chat's folder is read one folder at a time too (a 7,800-file chat was read whole, eight pages one after another, for
// the 36 at its top): the folder on screen, and each folder again as it is entered.
async function refreshList(readPreferences = false) {
  if (!state.root || !canRead() || (inWorkspace() && !copyOf())) return showList()
  // Drawn as it is asked: a folder not read yet says so (renderList) until its answer is drawn.
  // Whatever was still being read for the list before this one (the other root, say) has no say in it any more.
  const asked = (state.listing = inWorkspace() ? null : { heard: [] })
  renderList()
  if (inWorkspace()) return listDownTo(state.folder ?? '')
  // A folder this page was left in (its view state) that no read has named: every folder too, for the way up to it.
  const far = state.folder && !state.entries.some((e) => e.id === state.folder)
  let listError = null
  try {
    const place = rootPlace()
    const [, , preferences] = await Promise.all([
      readFolders([state.folder ?? ''], asked),
      far ? readFolderTree(asked) : null,
      readPreferences ? gugu.files.viewPreferences(place) : null,
    ])
    if (state.listing === asked && preferences) state.showAppData = preferences.showAppData
  } catch (error) {
    // The folder on screen is gone (deleted or moved away elsewhere): the top, read instead.
    if (error.code === 'not-found' && state.folder && state.listing === asked) {
      state.listing = null
      state.folder = null
      return refreshList(readPreferences)
    }
    if (state.listing === asked) forgetListed()
    listError = error.code === 'denied' ? state.t.denied : failureText(error)
  }
  if (state.listing !== asked) return
  state.listing = null
  state.listError = listError
  for (const change of asked.heard) take(change)
  showList()
}

function forgetListed() {
  state.entries = []
  state.listed = new Set()
  state.more = new Map()
  state.searched = null
}

// What a chat folder's list reads at a time: its folders, all of them, and a page of the rest, the latest change first (the
// list's own order, `workspace_list_as`). The host reads the top's first ahead (extension-bridge OPENING_LISTS).
const PAGE = 100

// Where a row stands in that order: later change first, then the larger id — as the database orders them.
const orderOf = (entry) => {
  const at = changedAt(entry) ?? ''
  const seconds = Math.floor((Date.parse(at) || 0) / 1000)
  const micros = Number((/\.(\d+)/.exec(at)?.[1] ?? '').padEnd(6, '0').slice(0, 6))
  return { seconds, micros, id: entry.id }
}
const ahead = (a, b) => a.seconds !== b.seconds ? a.seconds > b.seconds : a.micros !== b.micros ? a.micros > b.micros : a.id > b.id
// A folder read so far (state.more): the rows down to the last one read are all here; past it, not yet.
const readSoFar = (entry, folder) => {
  const last = state.more.get(folder)?.last
  return !last || isFolder(entry) || !ahead(last, orderOf(entry))
}

/**
 * Chat folders ('' the top, else a folder's id), all read at once: what is directly in each — its folders and its first
 * page — goes into the list in place of what was there, drawn once every answer is in. A page that comes back full leaves
 * the folder read so far (state.more): the rest is read when it is wanted (readMore).
 */
async function readFolders(folders, asked) {
  const chat = state.ctx.chat.id
  const answers = await Promise.all(folders.map((folder) => Promise.all([
    gugu.files.list({ chat, folder, limit: PAGE }),
    gugu.files.list({ chat, folder, kind: 'folder' }),
  ])))
  // Another chat by now, or a newer refresh: this one's answer is dropped.
  if (state.ctx?.chat?.id !== chat || inWorkspace() || (asked && state.listing !== asked)) return
  folders.forEach((folder, at) => {
    const parent = folder || null
    const [page, subfolders] = answers[at]
    const fresh = new Map([...page, ...subfolders].map((entry) => [entry.id, entry]))
    state.entries = [...state.entries.filter((entry) => (entry.parentId ?? null) !== parent), ...fresh.values()]
    state.listed.add(folder)
    if (page.length === PAGE) state.more.set(folder, { last: orderOf(page.at(-1)) })
    else state.more.delete(folder)
  })
  showList()
}

/**
 * The next page of a folder read so far, from where the rows it has end: as many rows as it holds down to the last one read
 * (its changes heard meanwhile — added, changed, gone — move that count as they move the database's). `all`: every page
 * left. Changes heard while it reads go over its answer.
 */
async function readMore(folder, all = false) {
  const chat = state.ctx.chat.id
  const at = state.more.get(folder)
  if (!at || at.reading) return at?.reading
  const parent = folder || null
  const heard = []
  at.reading = (async () => {
    for (let more = state.more.get(folder); more === at;) {
      const offset = state.entries.filter((entry) => (entry.parentId ?? null) === parent && !ahead(at.last, orderOf(entry))).length
      const page = await gugu.files.list({ chat, folder, offset, limit: all ? 1000 : PAGE })
      if (state.ctx?.chat?.id !== chat || state.more.get(folder) !== at) return
      const held = new Set(state.entries.map((entry) => entry.id))
      state.entries = [...state.entries, ...page.filter((entry) => !held.has(entry.id))]
      if (page.length === (all ? 1000 : PAGE)) at.last = orderOf(page.at(-1))
      else state.more.delete(folder)
      if (!all) break
    }
  })()
  at.heard = heard
  try {
    await at.reading
  } catch (error) {
    at.failed = true
    if (state.ctx?.chat?.id === chat) showBanner(error.code === 'denied' ? state.t.denied : fmt(state.t.failed, { e: error.message }), 'error')
  } finally {
    delete at.reading
    delete at.heard
  }
  for (const change of heard) take(change)
  showList()
}

/**
 * Every folder of the chat (not what is in them), for what needs them all: 「移动到…」, a folder far down whose way up is
 * drawn. Into the list beside what it has; a folder not entered yet is not read by this.
 */
async function readFolderTree(asked = null) {
  const chat = state.ctx.chat.id
  const folders = await gugu.files.list({ chat, kind: 'folder' })
  if (state.ctx?.chat?.id !== chat || inWorkspace() || (asked && state.listing !== asked)) return false
  const fresh = new Map(folders.map((entry) => [entry.id, entry]))
  state.entries = [...state.entries.filter((entry) => !fresh.has(entry.id)), ...fresh.values()]
  return true
}

/**
 * A chat folder pressed open: read once (one folder: what it holds now). One read before is not read again, the top or any
 * other: the chat's changes keep every folder listed here.
 */
function readChatFolder(folderId) {
  if (state.listed.has(folderId)) return
  const chat = state.ctx?.chat?.id
  void readFolders([folderId], null).catch((error) => {
    // Late, for a list no longer on screen: it has no say in the one that is.
    if (inWorkspace() || state.ctx?.chat?.id !== chat) return
    state.listError = error.code === 'denied' ? state.t.denied : fmt(state.t.failed, { e: error.message })
    showList()
  })
}

/**
 * One folder of the working copy ('' the top), as the file panel has it: what is directly in it, into the list beside the
 * folders read before — a folder of ten thousand files is never read whole. `again`: read it anew.
 */
// A folder named from outside (a path, a page restored): those above it first, whose rows its trail is drawn from.
async function listDownTo(folder) {
  const parts = folder ? folder.split('/') : []
  for (let depth = 0; depth < parts.length; depth++) await listFolder(parts.slice(0, depth).join('/'))
  return listFolder(folder, true)
}

async function listFolder(folder, again = false) {
  // A folder above the working copy has no change feed: it is read each time it is entered.
  if (!inWorkspace() || !copyOf() || (!again && !outsideFolder(folder) && state.listed.has(folder))) return showList()
  const copy = copyOf()
  const workspace = copy.id
  let listed
  try {
    listed = await gugu.files.list({ workspace, folder })
  } catch (error) {
    if (!inWorkspace() || copyOf()?.id !== workspace) return
    state.listError = error.code === 'denied' ? state.t.denied
      : copy.machine && error.code === 'unavailable' ? fmt(state.t.folderMachineOffline, { machine: copy.machine })
        : copy.machine && error.code === 'not-found' && !folder ? fmt(state.t.folderGone, { machine: copy.machine })
          : failureText(error)
    // The folder on screen says why it cannot be read now (its machine out of reach, say), not what it held before.
    if (folder === (state.folder ?? '')) state.entries = state.entries.filter((entry) => (entry.parentId ?? null) !== (folder || null))
    return showList()
  }
  if (!inWorkspace() || copyOf()?.id !== workspace) return
  const parent = folder || null
  state.listed.add(folder)
  // Where a tree is watched one folder at a time, a folder is heard once it is named.
  if (folder && !outsideFolder(folder) && !state.folderWatches.has(folder)) state.folderWatches.set(folder, gugu.files.onChanged({ workspace, folder }, heardIn('workspace')))
  // Another folder's answer says nothing of an error about the one on screen.
  if (folder === (state.folder ?? '')) state.listError = null
  state.entries = [...state.entries.filter((entry) => (entry.parentId ?? null) !== parent), ...listed]
  showList()
}

// What one root says of its files: heard only while that root is the one shown. A working copy says which paths changed:
// the folders shown here that hold them are read again (one folder each, as the file panel reads it).
const heardIn = (root) => (change) => {
  if (state.root !== root) return
  if (root === 'chat') return heard(change)
  // The folder on screen too: one its machine was too far away to list is in no list yet.
  if (change.kind === 'resync') return void new Set([...state.listed, state.folder ?? '']).forEach((folder) => listFolder(folder, true))
  const folders = (change.changes ?? []).map((c) => (c.path.includes('/') ? c.path.slice(0, c.path.lastIndexOf('/')) : ''))
  for (const folder of new Set(folders)) if (state.listed.has(folder)) void listFolder(folder, true)
}

// What the chat says of its files (#7257), or a working copy of a folder listed here: those as they are now, and the
// ids no longer there — into the list as it is, never listed again.
function heard(change) {
  if (change.kind !== 'entries') return
  state.listing?.heard.push(change)
  for (const at of state.more.values()) at.heard?.push(change)
  keepLater(take(change))
  showList()
}

// A change is read one file at a time, with what only a list says (`keep` — how long its cloud copy is kept —, `expiredAt`,
// `childCount`: the host reads them with the file). One it came without keeps the list's answer; a file new to the list
// with none is read again with its own folder — never the whole tree. Says those folders ('' the top).
const listed = ({ keep, availability, expiredAt, childCount }) => ({ keep, availability, expiredAt, childCount })
function take(change) {
  const before = new Map(state.entries.map((entry) => [entry.id, entry]))
  const listsKeep = state.entries.some((entry) => 'keep' in entry)
  const fresh = new Map(change.entries.map((entry) => [entry.id, 'keep' in entry || !before.has(entry.id) || !('keep' in before.get(entry.id)) ? entry : { ...listed(before.get(entry.id)), ...entry }]))
  state.entries = [...state.entries.filter((entry) => !fresh.has(entry.id) && !change.gone.includes(entry.id)), ...fresh.values()]
  if (state.searched) state.searched = { ...state.searched, entries: state.searched.entries.filter((entry) => !change.gone.includes(entry.id)) }
  if (!listsKeep) return []
  // An item come into, moved in or out of, or gone from a folder not read yet changes the count its row says
  // (childCount): the folder that row is listed in is read again.
  const recount = (entry) => {
    const folder = entry?.parentId && !state.listed.has(entry.parentId) ? before.get(entry.parentId) : null
    return folder ? [folder.parentId ?? ''] : []
  }
  return [
    ...[...fresh.values()].filter((entry) => !('keep' in entry) && entry.type !== 'folder').map((entry) => entry.parentId ?? ''),
    ...[...fresh.values()].flatMap((entry) => {
      const was = before.get(entry.id)
      return !was ? recount(entry) : was.parentId !== entry.parentId ? [...recount(entry), ...recount(was)] : []
    }),
    ...change.gone.map((id) => before.get(id)).flatMap(recount),
  ]
}

// Several files arriving together (an upload of ten) are one read of each folder they are in, a moment after the last.
const keepAsked = new Set()
const keepRead = debounce(() => {
  const folders = [...keepAsked].filter((folder) => state.listed.has(folder))
  keepAsked.clear()
  if (state.root === 'chat' && folders.length) void readFolders(folders, null).catch(() => {})
}, 800)
function keepLater(folders) {
  if (!folders.length) return
  for (const folder of folders) keepAsked.add(folder)
  keepRead()
}

function showList() {
  renderList()
  // A handed document has no folder on this page. A late folder read must not undo its rename.
  const fresh = !state.ctx?.file && state.shown && state.entries.find((e) => e.id === state.shown.id)
  if (fresh) {
    if (state.current?.entry.id === fresh.id) state.current.entry = fresh
    if (!$('doc-title').contains(document.activeElement)) $('doc-title').textContent = fresh.name
    showEntry(fresh)
  }
}

function relativeTime(iso) {
  if (!iso) return ''
  const seconds = Math.round((Date.parse(iso) - Date.now()) / 1000)
  if (!Number.isFinite(seconds)) return ''
  if (Math.abs(seconds) < 45) return state.t.justNow
  const rtf = new Intl.RelativeTimeFormat(state.ctx?.locale || 'en', { numeric: 'auto' })
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]]) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit)
  }
  return rtf.format(seconds, 'second')
}

// When a file last changed: its last edit, else its making.
const changedAt = (entry) => entry.updatedAt ?? entry.createdAt

const isFolder = (entry) => entry.type === 'folder'
// Hidden until 「显示隐藏文件」: a chat file whose name starts with a dot, or inside such a folder (.appdata, where Apps
// keep their data), as a computer hides them; and App data elsewhere — what an App's tab names as its chatFile (entry.appState, from
// its declaration). A file claimed by suffix is a person's.
// A working copy is the machine's own folder, shown as it is there: only a chat's files are hidden this way.
const hiddenName = (entry) => !inCopy(entry) && [entry.name ?? '', ...(entry.path ?? '').split('/')].some((part) => part.startsWith('.'))
const visibleEntry = (entry) => state.showAppData || (!entry.appState && !hiddenName(entry))

async function folderContextMenu(x, y) {
  if (inWorkspace() && !state.ctx?.file) {
    const here = state.entries.find((entry) => entry.id === state.folder)
    const openIn = !onThisComputer() ? [] : here ? openInActions(here) : folderOpenIn(copyOf().id)
    const make = canWriteHere() ? [{ text: state.t.new, children: makeHereItems() }] : []
    const terminal = here || !copyOf() || state.ctx?.workspace ? [] : terminalItems(copyOf().id)
    const items = [...make, ...(make.length && openIn.length ? [{ separator: true }] : []), ...openIn, ...terminal]
    return items.length ? void toggleMenu($('new-doc'), items, { point: { x, y } }) : undefined
  }
  if (state.ctx?.chat && !inWorkspace() && !state.ctx.file && canRead()) await chatFolderMenu(x, y, state.ctx.chat.id)
}

// A chat folder's own menu, on its empty space: whether hidden files show, and the folder's rules.
async function chatFolderMenu(x, y, chat) {
  const show = !state.showAppData
  try {
    const action = await gugu.showContextMenu({ x, y, items: [
      { id: 'app-data', label: state.showAppData ? state.t.hideAppData : state.t.showAppData }, { id: 'rules', label: state.t.folderRules }] })
    if (state.ctx?.chat?.id !== chat) return
    if (action === 'rules') return void showRulesDialog()
    if (action !== 'app-data') return
    const preference = await gugu.files.viewPreferences({ chat }, { showAppData: show })
    if (state.ctx?.chat?.id !== chat) return
    state.showAppData = preference.showAppData
    renderList()
  } catch (error) { showBanner(failureText(error), 'error', false, error) }
}
// What is directly in each folder, made once per list of entries (state.entries is replaced, never changed in place): a
// drawing of the list, and every dragover, asks it for every folder row.
let children = { of: null, map: new Map() }
function inside(folderId) {
  if (children.of !== state.entries) {
    const map = new Map()
    for (const e of state.entries) {
      const at = e.parentId ?? null
      if (!map.has(at)) map.set(at, [])
      map.get(at).push(e)
    }
    children = { of: state.entries, map }
  }
  return children.map.get(folderId) ?? []
}
// Where an entry is from the top, by its folders' names as the list has them now: an entry's own `path` was read with it,
// and a folder above it renamed or moved since leaves that stale (only the changed row is read again).
function pathOf(entry) {
  // Above the working copy a row is named by its path on the machine, `C:\Users\…` on Windows (`@@@above-the-copy`).
  if (outsideFolder(entry.id)) return entry.id
  const names = []
  for (let at = entry, hops = 0; at && hops <= 64; hops++) {
    names.unshift(at.name)
    if (!at.parentId) break
    const up = state.entries.find((e) => e.id === at.parentId)
    // A search's row whose folders are not read here: the way up is its path as it was found.
    if (!up) return [...(at.path ?? '').split('/').slice(0, -1), ...names].filter(Boolean).join('/')
    at = up
  }
  return names.join('/')
}

// Whether everything under a folder has been read: a folder not read yet is not empty for all the list knows.
const knownBelow = (folderId) => state.listed.has(folderId) && !state.more.has(folderId) && under(folderId).every((e) => !isFolder(e) || (state.listed.has(e.id) && !state.more.has(e.id)))

// Everything under a folder, however deep: what its delete takes with it, and where it cannot be moved into.
function under(folderId) {
  const found = []
  for (let next = inside(folderId); next.length; next = next.flatMap((e) => (isFolder(e) ? inside(e.id) : []))) found.push(...next)
  return found
}

// The folders of a list: 「附件」 first, the rest by name.
function folderOrder(a, b) {
  if (!!a.systemRole !== !!b.systemRole) return a.systemRole ? -1 : 1
  // A computer's hidden folders (.git) come after the ones a person is there for.
  if (a.name.startsWith('.') !== b.name.startsWith('.')) return a.name.startsWith('.') ? 1 : -1
  return compareNames(a, b, shownName, state.ctx?.locale)
}

// One list, one scroll: the folder on screen (子文件夹) — or, while filtering, every file whose name matches, wherever it
// is. Folders first, then the files of the kind picked and the filters set, in the order picked; by time, under today /
// yesterday / the past week / each month. As rows (a table when the pane is wide) or, for images and videos, a grid.
function renderList() {
  // A name being typed (改名, a new folder's name) is not drawn over — a change heard meanwhile is in state.entries, and
  // the list is drawn when the name is done (finish → refreshList).
  if (document.activeElement?.classList?.contains('rename-input')) return
  const t = state.t
  const list = $('file-list')
  const empty = $('files-empty')
  // The folder on screen is gone (deleted, or no longer seen): back to the top. A working copy's may not have been reached
  // yet: only the list of the one above says.
  const heardOf = !inWorkspace() || state.listed.has(state.folder?.includes('/') ? state.folder.slice(0, state.folder.lastIndexOf('/')) : '')
  if (state.folder && !outsideFolder(state.folder) && !state.listing && heardOf && !state.entries.some((e) => e.id === state.folder)) state.folder = null
  renderCrumbs()
  if (!state.root) return
  const choosing = inWorkspace() && !copyOf()
  document.querySelector('.files').classList.toggle('choosing-folder', choosing)
  if (choosing) {
    renderTools()
    return renderFolderChoice()
  }
  const needle = state.filter.trim().toLocaleLowerCase()
  // One clock for the whole list, the one relative times read (Date.now).
  const now = new Date(Date.now())
  // A search: what the database found by name across the chat, with what is read here (fresher, its changes heard). A
  // folder read so far: its rows down to the last one read; past that, its next page.
  const here = state.folder ?? ''
  const found = needle && state.searched?.needle === state.filter.trim() ? state.searched : null
  const partial = !needle && state.more.has(here)
  const shown = (needle ? [...new Map([...(found?.entries ?? []), ...state.entries].map((e) => [e.id, e])).values()]
    : inside(state.folder ?? null).filter((e) => !partial || readSoFar(e, here)))
    .filter(visibleEntry)
    .filter((e) => !needle || e.name.toLocaleLowerCase().includes(needle) || shownName(e).toLocaleLowerCase().includes(needle))
  const ofKind = (state.ofKind = shown.filter((e) => !isFolder(e) && (state.kind === 'all' || kindOf(e) === state.kind)))
  renderTools()
  // A folder not read yet, nothing of it known, is not empty: it says it is being read until its answer is drawn (what is
  // picked in it waits for that answer too).
  const filtering = Object.values(state.filters).some(Boolean)
  // Another order, a kind or a filter is about every file of the folder: the rest of it is read first.
  // (One whose read failed says so in the banner, and shows what it has.)
  // A file asked to be shown (`state.reveal`) and not read yet is further down the folder: the rest is read for it too.
  const revealed = state.reveal && !needle ? state.entries.find((e) => e.id === state.reveal && (e.parentId ?? '') === here) : undefined
  const wantsAll = partial && !state.more.get(here).failed && (state.sort !== 'recent' || state.kind !== 'all' || filtering || (!!state.reveal && !revealed))
  if (wantsAll) void readMore(here, true)
  if (wantsAll || (!shown.length && canRead() && !state.listError && !state.listed.has(state.folder ?? ''))) {
    list.replaceChildren()
    $('empty-upload').hidden = true
    empty.hidden = $('files-empty-progress').hidden = false
    $('files-empty-message').textContent = t.listing
    return
  }
  const folders = state.kind === 'all' && !filtering ? shown.filter(isFolder).sort(folderOrder) : []
  const picked = ofKind.filter((e) => matches(e, state.filters, machineOf, now)).sort(comparer(state.sort, shownName, changedAt, state.ctx?.locale))
  // Unreadable files stay in folded sections under the rest, each named by the service's evidenced reason.
  const files = picked.filter((e) => !fileUnavailable(e))
  const expired = picked.filter(fileUnavailable)
  const grid = viewOf(state.kind) === 'grid'
  list.classList.toggle('as-grid', grid)
  const item = (entry) => (grid && !isFolder(entry) ? gridItem(entry, now) : listItem(entry, now))
  const rows = []
  if (!grid && (folders.length || files.length)) rows.push(tableHead())
  if (folders.length && files.length) rows.push(sectionRow(t.folders))
  rows.push(...folders.map(item))
  // What is drawn. In the recent order, each time section under its own heading — a press folds it away (owner 11-06);
  // other orders: every file, one list. A long section shows its first SECTION_ROWS with 「再显示 N 条」 under them.
  const drawn = []
  const draw = (entries) => { for (const entry of entries) { rows.push(item(entry)); drawn.push(entry) } }
  // Its section is opened for it, in full: it is drawn wherever it falls.
  if (revealed) {
    const key = fileUnavailable(revealed) ? unavailableState(revealed) : sectionOf(changedAt(revealed), now).key
    state.closedSections.delete(key)
    state.openSections.add(key)
  }
  if (state.sort === 'recent') {
    const sections = []
    for (const entry of files) {
      const at = sectionOf(changedAt(entry), now)
      if (at.key !== sections.at(-1)?.at.key) sections.push({ at, entries: [] })
      sections.at(-1).entries.push(entry)
    }
    sections.forEach(({ at, entries }, index) => {
      // The last section of a folder read so far goes on past what is read: no count, and its 「再显示」 reads on.
      const open = partial && index === sections.length - 1
      const closed = state.closedSections.has(at.key)
      rows.push(sectionToggle(at, open ? null : entries.length, closed))
      if (closed) return
      const cut = state.openSections.has(at.key) ? entries.length : SECTION_ROWS
      draw(entries.slice(0, cut))
      if (open) rows.push(moreRow(at, null, () => readMore(here)))
      else if (entries.length > cut) rows.push(moreRow(at, entries.length - cut))
    })
    if (partial && !sections.length) rows.push(moreRow(null, null, () => readMore(here)))
  } else {
    if (folders.length && files.length) rows.push(sectionRow(t.files))
    draw(files)
  }
  if (found?.full) rows.push(moreRow(null, null, () => find(true)))
  for (const block of UNAVAILABLE_BLOCKS) {
    const entries = expired.filter((entry) => unavailableState(entry) === block.key)
    if (!entries.length) continue
    const open = state.openSections.has(block.key)
    rows.push(sectionToggle(block, partial ? null : entries.length, !open, state.openSections))
    if (open) draw(entries)
  }
  list.replaceChildren(...rows)
  // 多选: what is picked stays picked while it is on screen; the order a range runs along is the order drawn (a folded
  // section, or the rows past 「再显示」, are not on screen: neither picked nor in a range).
  state.order = drawn.map((e) => e.id)
  // The file asked to be shown, drawn (or the folder read to its end without it): it is the one picked, in sight.
  const shownRow = revealed && state.order.includes(revealed.id) ? revealed.id : null
  if (shownRow) state.picked = new Set([shownRow])
  if (revealed || (state.reveal && !partial && !state.listing)) state.reveal = null
  for (const id of state.picked) if (!state.order.includes(id)) state.picked.delete(id)
  renderPicks()
  if (shownRow) [...list.querySelectorAll('li.file')].find((li) => li.dataset.id === shownRow)?.scrollIntoView({ block: 'center' })
  // A row's menu goes with its row (the list is drawn anew when the workspace changes).
  if (state.menuAnchor && !state.menuAnchor.isConnected) closeMenu()
  if (state.details) {
    const fresh = state.entries.find((e) => e.id === state.details.id)
    if (fresh) showDetails(fresh)
    else closeDetails()
  }
  const count = folders.length + picked.length
  empty.hidden = count > 0
  $('files-empty-progress').hidden = true
  // A folder this App may not read is never read: it says so (a read is not on its way).
  $('files-empty-message').textContent = state.listError
    ?? (!canRead() ? t.denied : needle ? fmt(t.noMatch, { q: state.filter.trim() }) : filtering && ofKind.length ? t.noFiltered
      : state.kind !== 'all' && shown.length ? t.noKind : state.folder || inWorkspace() ? t.folderEmpty : t.noFiles)
  $('files-empty-detail').textContent = !state.folder && inTaskHome() && !needle && !state.listError ? t.taskHomeEmptyDetail : ''
  $('empty-upload').hidden = !canWriteHere() || !!needle || !!state.listError || (state.kind !== 'all' && shown.length > 0) || filtering
}

/** How many files a time section shows before 「再显示 N 条」. */
const SECTION_ROWS = 20

/** The blocks at the bottom of a list, each under its own heading: the expired ones, closed unless its key is in `openSections`. */
const UNAVAILABLE_BLOCKS = ['expired', 'deleted', 'unavailable'].map((key) => ({ key, kind: key }))

/**
 * A section's heading: the whole line folds the section away and back, with how many files are in it. A press flips its
 * key in `flips` — the folded-away ones for a time section, the opened ones for one closed until pressed.
 */
function sectionToggle(section, count, closed, flips = state.closedSections) {
  const li = sectionRow('')
  li.classList.add('list-section-toggle')
  if (UNAVAILABLE_BLOCKS.includes(section)) li.dataset.block = section.key
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'section-toggle' })
  button.setAttribute('aria-expanded', String(!closed))
  const chevron = document.createElement('gugu-icon')
  chevron.setAttribute('name', closed ? 'chevron-right' : 'chevron-down')
  button.append(
    Object.assign(document.createElement('span'), { textContent: sectionName(section) }),
    Object.assign(document.createElement('span'), { className: 'section-count', textContent: count === null ? '' : String(count) }),
    chevron)
  button.onclick = () => {
    if (flips.has(section.key)) flips.delete(section.key)
    else flips.add(section.key)
    renderList()
  }
  li.append(button)
  return li
}

/** Under a long section: the rest of it, one press away. `rest` null: how many is not known yet — `more` reads them. */
function moreRow(section, rest, more) {
  const li = sectionRow('')
  li.classList.add('list-more')
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'section-more', textContent: rest === null ? state.t.showMoreUnknown : fmt(state.t.showMore, { n: rest }) })
  button.onclick = () => {
    if (section) state.openSections.add(section.key)
    renderList()
    void more?.()
  }
  li.append(button)
  return li
}

function sectionRow(text) {
  const li = document.createElement('li')
  li.className = 'list-section'
  li.setAttribute('role', 'presentation')
  li.textContent = text
  return li
}

function sectionName(section) {
  const t = state.t
  if (section.kind !== 'month') return t[section.kind]
  return new Intl.DateTimeFormat(state.ctx?.locale || 'en', { year: 'numeric', month: 'long' }).format(new Date(section.year, section.month - 1, 1))
}

// The table's head (drawn only where the pane is wide, style.css): its columns, the sortable ones a press away.
function tableHead() {
  const t = state.t
  const li = document.createElement('li')
  li.className = 'table-head'
  li.setAttribute('role', 'presentation')
  const column = (cell, text, sort) => {
    const head = document.createElement(sort ? 'button' : 'span')
    head.dataset.cell = cell
    head.textContent = text
    if (sort) {
      head.type = 'button'
      if (state.sort === sort) head.setAttribute('aria-current', 'true')
      head.onclick = () => setSort(sort)
    }
    return head
  }
  const all = Object.assign(document.createElement('button'), { type: 'button', className: 'pick-all' })
  all.setAttribute('role', 'checkbox')
  all.setAttribute('aria-label', t.pickAll)
  all.onclick = () => pickAll()
  li.append(all, column('name', t.col_name, 'name'), column('when', t.col_when, 'recent'), column('size', t.col_size, 'size'))
  return li
}

// The way a kind is shown (list or grid), as the person last left it on this device; images and videos open as a grid.
function viewOf(kind) {
  return remembered(`view.${kind}`, ['list', 'grid'], defaultView(kind))
}

// What the 「存放」 filter calls the machine a project file stays on.
function machineOf(storedOn) {
  return storedOn.machine ?? fmt(state.t.machineOf, { owner: storedOn.owner })
}

// The kinds (全部 / 文档 / 图片和视频 / 其他), the order and the view, above the list (kept on this device); under them the
// filters this list has something to pick by (上传者; 存放 where a file stays on a machine; 保留方式 where one has a cloud copy).
const canAddHere = () => canWriteHere() && !(inWorkspace() && state.listError)

function renderTools() {
  const t = state.t
  // A folder that cannot be read now has nowhere to put anything.
  const canAdd = canAddHere()
  $('new-doc').hidden = !canAdd
  $('place-switch').setAttribute('aria-label', t.title)
  // Only one place here (a chat with no computer): nothing to switch between, so no switch.
  $('place-switch').hidden = rootsOf(state.ctx).length < 2
  for (const button of $('place-switch').children) {
    const root = button.dataset.root
    const [name, short] = button.querySelectorAll('span')
    name.textContent = button.title = root === 'chat' ? t.chatFolder : t.workingCopy
    short.textContent = root === 'chat' ? t.chatFolderShort : t.workingCopyShort
    button.setAttribute('aria-pressed', String(state.root === root))
    button.onclick = () => enterRoot(root)
  }
  const kinds = $('kinds')
  if (kinds.childElementCount !== KINDS.length) {
    kinds.replaceChildren(...KINDS.map((kind) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.kind = kind
      button.onclick = () => {
        clearPicks()
        state.kind = kind
        remember('kind', kind)
        renderList()
        $('file-list').scrollTop = 0
      }
      return button
    }))
  }
  kinds.setAttribute('aria-label', t.kinds)
  for (const button of kinds.children) {
    button.textContent = t[`kind_${button.dataset.kind}`]
    button.setAttribute('aria-pressed', String(button.dataset.kind === state.kind))
  }
  const filtered = Object.values(state.filters).some(Boolean)
  $('sort-label').textContent = filtered ? `${t[`sort_${state.sort}`]} (${t.filtered})` : t[`sort_${state.sort}`]
  $('sort').title = t.sort
  $('sort').setAttribute('aria-label', `${t.sort}: ${t[`sort_${state.sort}`]}${filtered ? ` (${t.filtered})` : ''}`)
  $('sort').setAttribute('aria-pressed', String(filtered))
  $('views').setAttribute('aria-label', t.views)
  for (const button of $('views').children) {
    const label = t[`view_${button.dataset.view}`]
    button.title = label
    button.setAttribute('aria-label', label)
    button.setAttribute('aria-pressed', String(viewOf(state.kind) === button.dataset.view))
  }
  fitTools($('place-switch').parentElement, $('sort-label'))
}

// The filters (who sent a file, where it is kept, how long it is kept) are in the order's menu, under its orders (owner
// 11-06: no row of chips over the list): one submenu per filter there is something to pick by, a set one saying what it is
// set to, and 「清除筛选」 while one is. A set filter shows on the order's button too.
function filterItems(files, now) {
  const t = state.t
  const people = new Map()
  for (const entry of files) if (entry.createdBy && entry.createdBy.kind !== 'system' && entry.createdBy.id) people.set(entry.createdBy.id, entry.createdBy)
  const machines = [...new Set(files.filter((e) => e.storedOn).map((e) => machineOf(e.storedOn)))]
  const kept = new Set(files.map((e) => keptAs(e, now)).filter(Boolean))
  const options = {
    who: people.size > 1 || state.filters.who ? [...people.values()].map((person) => [person.id, nameOf(person)]) : [],
    where: machines.length || state.filters.where ? [['cloud', t.cloud], ...machines.map((name) => [name, name])] : [],
    keep: kept.size || state.filters.keep ? [['temporary', t.keep_temporary], ['soon', t.keep_soon], ['kept', t.keep_kept]] : [],
  }
  const items = []
  for (const key of ['who', 'where', 'keep']) {
    if (!options[key].length) continue
    const set = state.filters[key]
    const label = set ? options[key].find(([value]) => value === set)?.[1] ?? set : null
    items.push({
      text: label ? `${t[`filter_${key}`]}: ${label}` : t[`filter_${key}`],
      children: [[null, t.anyone], ...options[key]].map(([value, text]) => ({
        text, ...(key === 'who' && value ? { person: value.replace(/^user:/, '') } : {}), checked: (state.filters[key] ?? null) === value, run: () => setFilter(key, value),
      })),
    })
  }
  if (Object.values(state.filters).some(Boolean)) {
    items.push({ text: t.clearFilters, run: () => {
      clearPicks()
      state.filters = { who: null, where: null, keep: null }
      renderList()
    } })
  }
  return items
}

function setFilter(key, value) {
  clearPicks()
  state.filters = { ...state.filters, [key]: value }
  renderList()
  $('file-list').scrollTop = 0
}

function setSort(sort) {
  state.sort = sort
  remember('sort', sort)
  renderList()
}

function folderSortItems() {
  const t = state.t
  const filters = filterItems(state.ofKind ?? [], new Date(Date.now()))
  return [...SORTS.map((sort) => ({
    text: t[`sort_${sort}`],
    checked: state.sort === sort,
    run: () => setSort(sort),
  })), ...(filters.length ? [{ separator: true }, ...filters] : [])]
}

function sortMenu() {
  toggleMenu($('sort'), folderSortItems())
}

// Where the list is: the way up and each folder from the top; a press goes there, a dropped file moves there. A computer's
// folder always says which folder it is (its path when this machine can tell, else the machine); a chat's folder has nothing
// to say at its top. Up goes on past a working copy's top, through its machine's folders, only read (`@@@above-the-copy`).
function renderCrumbs() {
  // Its machine's gugu is too old to tell this one what changes there: listed as ever, read again when entered — said on
  // its own line, which stays in view where the path's own notes give way.
  const live = inWorkspace() ? copyOf() : null
  $('list-note').hidden = live?.liveChanges !== false
  $('list-note').textContent = live?.liveChanges === false ? fmt(state.t.folderNotLive, { machine: live.machine }) : ''
  const nav = $('crumbs')
  const t = state.t
  holdBack(backStepWanted())
  if (!inWorkspace() && !state.folder) {
    nav.hidden = true
    nav.replaceChildren()
    return
  }
  // A search looks through everything read, not this folder: the line says so by stopping at the top.
  const searching = !!state.filter.trim()
  const trail = []
  for (let at = searching ? null : state.entries.find((e) => e.id === state.folder); at; at = state.entries.find((e) => e.id === at.parentId)) trail.unshift(at)
  const up = document.createElement('button')
  up.type = 'button'
  up.className = 'back'
  // An icon only, named on hover (design review 12-06): a word here read as the path's first folder.
  up.innerHTML = '<gugu-icon name="chevron-left"></gugu-icon>'
  up.title = t.up
  up.setAttribute('aria-label', t.up)
  up.disabled = outsideFolder(state.folder) ? !parentPath(state.folder) : !state.folder && !(choosesFolder() && copyOf()) && !aboveCopy()
  up.onclick = goUp
  const crumb = (text, folderId, current) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'crumb'
    button.textContent = text
    button.title = text
    if (current) button.setAttribute('aria-current', 'page')
    else button.onclick = () => enterFolder(folderId)
    dropOnto(button, folderId)
    return button
  }
  // Several folders: 电脑文件 is the way back to picking one, and the only crumb until one is picked.
  const choosing = inWorkspace() && choosesFolder()
  if (inWorkspace() && !copyOf()) {
    nav.replaceChildren(Object.assign(crumb(t.workingCopy, null, true), { onclick: null }))
    nav.hidden = false
    return
  }
  const copy = inWorkspace() ? copyOf() : null
  const lead = choosing ? [Object.assign(crumb(t.workingCopy, null, false), { onclick: () => pickFolder(null) }), Object.assign(document.createElement('span'), { className: 'crumb-sep', textContent: '/' })] : []
  if (outsideFolder(state.folder)) {
    // Above the working copy: each folder of the path from its machine's top, the working copy's own among them.
    const path = []
    for (let at = state.folder; at; at = parentPath(at)) path.unshift(at)
    const parts = [up, ...lead]
    const separator = state.folder.includes('\\') && !state.folder.includes('/') ? '\\' : '/'
    path.forEach((at, i) => {
      if (i > 1) parts.push(Object.assign(document.createElement('span'), { className: 'crumb-sep', textContent: separator }))
      parts.push(crumb(i ? at.replace(/[/\\]+$/, '').split(/[/\\]/).pop() : at, at, i === path.length - 1))
    })
    parts.push(Object.assign(document.createElement('span'), { className: 'crumbs-note crumbs-read-only', textContent: t.readOnly }))
    nav.replaceChildren(...parts)
    nav.hidden = false
    if (nav.dataset.path !== state.folder) nav.scrollLeft = nav.scrollWidth
    nav.dataset.path = state.folder
    return
  }
  const home = crumb(rootName(), null, !state.folder)
  if (copy?.root) {
    home.classList.add('crumb-root')
    home.replaceChildren(Object.assign(document.createElement('bdi'), { textContent: copy.deviceLabel ? `${copy.deviceLabel}: ${copy.root}` : copy.root }))
    if (onThisComputer(copy)) home.addEventListener('contextmenu', (event) => {
      const items = folderOpenIn(copy.id)
      if (!items.length) return
      event.preventDefault()
      toggleMenu(home, items, { point: { x: event.clientX, y: event.clientY } })
    })
  }
  const parts = [up, ...lead, home]
  trail.forEach((folder, i) => {
    parts.push(Object.assign(document.createElement('span'), { className: 'crumb-sep', textContent: '/' }))
    parts.push(crumb(shownName(folder), folder.id, i === trail.length - 1))
  })
  if (copy?.thisMachine === false) parts.push(Object.assign(document.createElement('span'), { className: 'crumbs-note crumbs-read-only', textContent: t.readOnly }))
  if (inTaskHome() && !state.folder && state.entries.length) parts.push(Object.assign(document.createElement('span'), { className: 'crumbs-note', textContent: t.taskHomeNote }))
  nav.replaceChildren(...parts)
  nav.hidden = false
  // Only a new path scrolls to its end: a redraw leaves the person's own scrolling alone.
  const path = trail.map((folder) => folder.id).join('/')
  if (nav.dataset.path !== path) nav.scrollLeft = nav.scrollWidth
  nav.dataset.path = path
}

// What the top of this root is called: a working copy by its path, or on another machine by that machine.
function rootName() {
  if (!inWorkspace()) return state.t.chatFolder
  const { root, deviceLabel } = copyOf()
  return root ?? (deviceLabel ? `${deviceLabel}: ${state.t.workingCopy}` : state.t.workingCopy)
}

// 按名称筛选 opens in the bar (see style.css); Esc, 取消 or 🔍 again empties it and puts the bar back as it was.
function showSearch(open, focus = open) {
  $('search').hidden = !open
  $('search-toggle').setAttribute('aria-expanded', String(open))
  // Search hides the place switch without resizing the bar. Measure again once the switch is back.
  if (!open) fitTools($('place-switch').parentElement, $('sort-label'))
  if (focus) $('filter').focus()
}

// A press of 🔍 itself leaves no focus ring on it; Esc and 取消 hand the keyboard back with one.
function closeSearch(pressed = false) {
  if (state.filter) setFilterText('')
  showSearch(false)
  const target = phoneGroupFolderMenu() ? $('file-list').closest('aside') : $('search-toggle')
  target?.focus({ focusVisible: !pressed })
}

function setFilterText(text) {
  clearPicks()
  state.filter = $('filter').value = text
  $('filter-clear').hidden = !text
  renderList()
  if (state.filter.trim() && state.root === 'chat') findSoon()
}

// A search names files in every folder: the database finds them by name, a page at a time (what is read here already is
// searched meanwhile). `more`: the next page of the same search.
const SEARCH_PAGE = 200
async function find(more = false) {
  const needle = state.filter.trim()
  const chat = state.ctx?.chat?.id
  if (!needle || !chat || state.root !== 'chat') return
  const had = more && state.searched?.needle === needle ? state.searched.entries : []
  try {
    const page = await gugu.files.list({ chat, name: needle, offset: had.length, limit: SEARCH_PAGE })
    if (state.filter.trim() !== needle || state.ctx?.chat?.id !== chat) return
    const held = new Set(had.map((entry) => entry.id))
    state.searched = { needle, entries: [...had, ...page.filter((entry) => !held.has(entry.id))], full: page.length === SEARCH_PAGE }
  } catch (error) {
    return showBanner(error.code === 'denied' ? state.t.denied : fmt(state.t.failed, { e: error.message }), 'error')
  }
  renderList()
}
const findSoon = debounce(() => void find(), 250)

// One folder up (上一级, and the host's Back on the phone while in a folder).
// One of a project's folders picked, or (null) back to picking.
function pickFolder(workspace) {
  hideBanner()
  clearPicks()
  state.pickedFolder = workspace
  state.folder = null
  state.listError = null
  forgetListed()
  watchHere(state.ctx, rootsOf(state.ctx))
  renderList()
  if (workspace) void refreshList()
}

// The way to a project's folders: each by its name, its machine and its path; an offline machine's is there, and says so.
function renderFolderChoice() {
  const t = state.t
  const list = $('file-list')
  list.classList.remove('as-grid')
  $('files-empty').hidden = true
  list.replaceChildren(...chatFolders().map((folder) => {
    const li = Object.assign(document.createElement('li'), { className: 'file' })
    li.dataset.folder = ''
    if (!folder.online) li.dataset.offline = ''
    const open = Object.assign(document.createElement('button'), { type: 'button', className: 'file-open', onclick: () => pickFolder(folder.workspace) })
    open.title = folder.path
    open.append(folderMark())
    const title = Object.assign(document.createElement('span'), { className: 'file-title' })
    title.append(Object.assign(document.createElement('span'), { className: 'file-name', textContent: folder.path.split(/[\\/]/).filter(Boolean).pop() ?? folder.path }))
    const meta = Object.assign(document.createElement('span'), { className: 'file-meta' })
    if (!folder.thisMachine) meta.append(`${folder.machine}${folder.online ? '' : ` (${t.machineOffline})`} `)
    // A long path gives way at its start: its end is what tells two folders apart.
    const where = Object.assign(document.createElement('span'), { className: 'folder-path' })
    where.append(Object.assign(document.createElement('bdi'), { textContent: folder.path }))
    meta.append(where)
    open.append(title, meta)
    li.append(open)
    li.addEventListener('contextmenu', (event) => {
      const items = [...(folder.thisMachine ? folderOpenIn(folder.workspace) : []), ...terminalItems(folder.workspace)]
      if (!items.length) return
      event.preventDefault()
      toggleMenu(open, items, { point: { x: event.clientX, y: event.clientY } })
    })
    return li
  }))
}

function goUp() {
  if (!state.folder && inWorkspace() && choosesFolder()) return pickFolder(null)
  if (!state.folder) return aboveCopy() && enterFolder(aboveCopy())
  if (outsideFolder(state.folder)) return parentPath(state.folder) && enterFolder(parentPath(state.folder))
  enterFolder(state.entries.find((e) => e.id === state.folder)?.parentId ?? null)
}

// With a file's details up, or in a folder, the host's Back (the phone's back key) is a step here rather than leaving
// the App (gugu.navigation.onBack): the details close first, then a folder up; at the top it is the host's again. One claim or release at a time; `state.releaseBack` is set only once a claim has
// succeeded, so a failed claim is tried again on the next change.
const backStepWanted = () => !!state.details || ((!!state.folder || (inWorkspace() && choosesFolder() && !!copyOf())) && !state.ctx?.file)
const stepBack = () => state.details ? closeDetails() : goUp()
let backStep = Promise.resolve()
function holdBack(want) {
  if (typeof gugu.navigation?.onBack !== 'function') return
  state.backWanted = want
  backStep = backStep.then(async () => {
    if (state.backWanted === !!state.releaseBack) return
    try {
      if (state.releaseBack) {
        const release = state.releaseBack
        state.releaseBack = null
        await release()
      } else {
        state.releaseBack = await gugu.navigation.onBack(stepBack)
      }
    } catch (error) {
      showBanner(fmt(state.t.failed, { e: error.message }), 'error')
    }
  })
}

// A path back into the working copy is its folder there; any other folder stays as it is named.
function copyFolderOf(folderId) {
  const root = outsideFolder(folderId) && inWorkspace() ? copyOf()?.root : null
  if (root && folderId === root) return null
  if (root && folderId.startsWith(root) && /^[/\\]/.test(folderId.slice(root.length))) return folderId.slice(root.length + 1).replace(/\\/g, '/')
  return folderId
}

function enterFolder(folderId) {
  folderId = copyFolderOf(folderId)
  hideBanner()
  clearPicks()
  state.folder = folderId
  if (state.filter) {
    state.filter = ''
    $('filter').value = ''
    $('filter-clear').hidden = true
  }
  showSearch(false)
  $('file-list').scrollTop = 0
  // A chat folder found by a search whose way up is not read yet: read as a page left in it is (refreshList), the folders
  // above it with it. Drawn before that, it is not among what was read and would be taken for gone.
  if (!inWorkspace() && state.root === 'chat' && folderId && !state.entries.some((e) => e.id === folderId)) return void refreshList()
  renderList()
  // A folder is read when it is entered, once (a chat's again on a refresh).
  if (inWorkspace()) void listFolder(folderId ?? '')
  else if (state.root === 'chat') readChatFolder(folderId ?? '')
}

// One of the two roots picked (the place switch).
function enterRoot(root) {
  if (!rootsOf(state.ctx).includes(root)) return
  if (state.root === root) return
  state.root = root
  remember(rootChoiceKey(state.ctx), root)
  state.folder = null
  state.filter = ''
  $('filter').value = ''
  state.filters = { who: null, where: null, keep: null }
  forgetListed()
  state.listError = null
  hideBanner()
  clearPicks()
  renderList()
  void refreshList(root === 'chat')
}

// A row or a crumb a dragged file can land on (desktop): the folder it stands for (null, the top).
function dropOnto(el, folderId) {
  const fits = () => {
    const moving = state.dragging
    if (!moving || !canWriteHere() || (moving.parentId ?? null) === folderId || moving.id === folderId) return false
    return !(isFolder(moving) && under(moving.id).some((e) => e.id === folderId))
  }
  el.addEventListener('dragover', (event) => {
    if (!fits() && !droppingFiles(event)) return
    event.preventDefault()
    el.classList.add('drop-target')
  })
  el.addEventListener('dragleave', () => el.classList.remove('drop-target'))
  el.addEventListener('drop', (event) => {
    el.classList.remove('drop-target')
    if (droppingFiles(event)) {
      event.preventDefault()
      event.stopPropagation()
      return void uploadDropped(event.dataTransfer, folderId ?? '')
    }
    if (!fits()) return
    event.preventDefault()
    const moving = state.dragging
    state.dragging = null
    moveTo(moving, folderId)
  })
}

async function moveTo(entry, folderId) {
  hideBanner()
  try {
    await gugu.files.move(entry, { folder: folderId ?? '' })
  } catch (error) {
    // Not moved: the row stays where it is, with the banner saying why.
    return showBanner(error.code === 'name-taken' ? fmt(state.t.nameTaken, { name: entry.name }) : failureText(error), 'error', false, error)
  }
  if (inWorkspace()) await readAgain(entry, folderId ?? '')
  await refreshList()
}

// 「移动到…」: every folder of the chat, the top first, each under the one it is in; not the entry itself or what is
// under it (a folder cannot go inside itself). Where it is now is marked and cannot be picked.
async function showMoveDialog(entry) {
  if (!canWriteHere(entry) || entry.systemRole || state.current?.entry.id === entry.id && state.current.file.readOnly) return
  // A document page has no directory subscription. Read its chat's folders only when Move is chosen; the same tree below.
  if (state.ctx.file) {
    const current = state.current, file = state.ctx.file, chat = state.ctx.chat?.id
    try {
      const entries = await gugu.files.list({ chat: entry.chat, kind: 'folder' })
      if (state.current !== current || state.ctx.file?.id !== file.id || state.ctx.file?.chat !== file.chat
        || state.ctx.chat?.id !== chat || !canWriteHere(entry) || current?.file.readOnly) return
      state.entries = entries
    } catch (error) {
      if (state.current === current && state.ctx.file?.id === file.id && state.ctx.chat?.id === chat) {
        showBanner(error.code === 'denied' ? state.t.denied : failureText(error), 'error', false, error)
      }
      return
    }
  }
  // Every folder of the chat is a place to move to: all of them, read as the dialog opens (not what is in them).
  if (!state.ctx.file && state.root === 'chat') {
    try {
      if (!(await readFolderTree())) return
    } catch (error) {
      return showBanner(error.code === 'denied' ? state.t.denied : fmt(state.t.failed, { e: error.message }), 'error')
    }
  }
  const t = state.t
  const off = new Set(isFolder(entry) ? [entry.id, ...under(entry.id).map((e) => e.id)] : [])
  const rows = []
  const add = (folderId, depth) => {
    // A hidden folder is a place to move to only while hidden files are shown, as it is in the list.
    for (const folder of inside(folderId).filter(isFolder).filter(visibleEntry).sort(folderOrder)) {
      if (off.has(folder.id)) continue
      rows.push({ id: folder.id, name: shownName(folder), depth })
      add(folder.id, depth + 1)
    }
  }
  rows.push({ id: null, name: t.chatFolder, depth: 0 })
  add(null, 1)
  $('move-title').textContent = fmt(t.moveTitle, { name: shownName(entry) })
  $('move-targets').replaceChildren(...rows.map((row) => {
    const li = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'move-target'
    button.style.paddingInlineStart = `${8 + row.depth * 16}px`
    button.append(folderMark(), Object.assign(document.createElement('span'), { textContent: row.name }))
    const here = (entry.parentId ?? null) === row.id
    if (here) {
      button.disabled = true
      button.append(Object.assign(document.createElement('span'), { className: 'file-path', textContent: t.here }))
    }
    button.onclick = () => {
      closeMoveDialog()
      moveTo(entry, row.id)
    }
    li.append(button)
    return li
  }))
  $('move-dialog').hidden = false
  $('move-targets').querySelector('button:not(:disabled)')?.focus({ preventScroll: true })
}

function closeMoveDialog() {
  $('move-dialog').hidden = true
  $('move-targets').replaceChildren()
}

// 「文件夹规则」: the chat folder's rules as their text. Every member reads them; whoever may change them (the database
// says: a group's owner and admins, either side of a private chat) saves the whole text, at the revision it was read at.
async function showRulesDialog(refused = null) {
  const chat = state.ctx?.chat?.id
  if (!chat) return
  let read, cm
  try {
    [read, cm] = await Promise.all([gugu.files.rules({ chat }), editorKit()])
  } catch (error) {
    return showBanner(failureText(error), 'error')
  }
  if (state.ctx?.chat?.id !== chat) return
  state.rules = { chat, revision: read.revision }
  // The statement that refused, where it still is: rules someone changed since are shown as they are now, unmarked.
  const lines = read.rules.split('\n')
  const said = refused && String(refused.rule ?? '').split('\n')[0].trim()
  const at = said && lines[refused.line - 1]?.includes(said) ? refused.line : 0
  rulesEditor(cm, read.rules, read.canEdit, at)
  $('rules-hint').textContent = [state.t.rulesHint, ...(read.canEdit ? [] : [state.t.rulesReadOnly]), ...(refused && !at ? [state.t.rulesMoved] : [])].join('\n')
  $('rules-save').hidden = !read.canEdit
  $('rules-cancel').textContent = read.canEdit ? state.t.cancel : state.t.close
  $('rules-error').hidden = true
  $('rules-dialog').hidden = false
  state.rulesView.focus()
  if (at) state.rulesView.dispatch({ effects: cm.EditorView.scrollIntoView(state.rulesView.state.doc.line(at).from, { y: 'center' }) })
}

// The rules as an editor of the App's own kind, for its line numbers: a refusal names its statement by line, and a
// long statement wraps. Each opening is a new text (its own undo); `marked` is the line of the statement that refused
// what was just tried, shown until the text changes (after which a line number no longer says which statement).
function rulesEditor(cm, text, editable, marked) {
  const mark = new cm.state.Compartment()
  const refusedLine = (doc) => cm.EditorView.decorations.of(cm.view.Decoration.set([cm.view.Decoration.line({ class: 'cm-rule-refused' }).range(doc.line(marked).from)]))
  const start = cm.EditorState.create({
    doc: text,
    extensions: [
      cm.minimalSetup,
      cm.view.lineNumbers(),
      cm.EditorView.lineWrapping,
      editorTheme(cm, false),
      cm.view.placeholder(state.t.rulesExample),
      cm.EditorState.readOnly.of(!editable),
      cm.EditorView.contentAttributes.of({ spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
      mark.of([]),
      cm.EditorView.updateListener.of((update) => {
        if (update.docChanged && mark.get(update.state)?.length !== 0) update.view.dispatch({ effects: mark.reconfigure([]) })
      }),
    ],
  })
  state.rulesView ??= new cm.EditorView({ parent: $('rules-text') })
  state.rulesView.setState(start)
  $('rules-text').toggleAttribute('data-read-only', !editable)
  if (marked) state.rulesView.dispatch({ effects: mark.reconfigure(refusedLine(start.doc)) })
}

function closeRulesDialog() {
  $('rules-dialog').hidden = true
  state.rules = null
}

// Why rules were not saved: where the text does not parse (in Chinese, the database's sentence as rules-messages.js
// puts it), that someone else saved first, or the refusal as it is.
function rulesRefusalText(error) {
  if (error.detail?.reason !== 'rules-syntax') return error.code === 'content-changed' ? state.t.rulesChanged : failureText(error)
  const message = (isZh(state.ctx?.locale) && rulesMessageZh(error.detail.message)) || error.detail.message
  return fmt(state.t.rulesSyntax, { ...error.detail, message })
}

// The caret goes where the text does not parse. The database counts a column in characters, the editor in UTF-16 units.
function showRulesMistake({ line, column }) {
  const view = state.rulesView
  if (!(line >= 1 && line <= view.state.doc.lines)) return
  const row = view.state.doc.line(line)
  const at = row.from + Array.from(row.text).slice(0, Math.max(0, column - 1)).join('').length
  view.dispatch({ selection: { anchor: at }, effects: state.cm.EditorView.scrollIntoView(at, { y: 'center' }) })
  view.focus()
}

async function saveRules() {
  const open = state.rules
  if (!open || $('rules-save').disabled) return
  $('rules-save').disabled = true
  const saved = await gugu.files.setRules({ chat: open.chat }, state.rulesView.state.doc.toString(), { revision: open.revision }).then(() => null, (error) => error)
  $('rules-save').disabled = false
  if (state.rules !== open) return
  if (saved) {
    $('rules-error').textContent = rulesRefusalText(saved)
    $('rules-error').hidden = false
    if (saved.detail?.reason === 'rules-syntax') showRulesMistake(saved.detail)
    return
  }
  closeRulesDialog()
  showBanner(state.t.rulesSaved, 'info')
}

function folderMark() {
  const mark = document.createElement('gugu-file-mark')
  mark.className = 'file-mark'
  mark.setAttribute('folder', '')
  return mark
}

// A person or an agent by name, the system as itself (entry.createdBy, §2.4).
// A member by name. A line of text says an agent is one; a menu row (`person`) is drawn by the host with the member's avatar.
const nameOf = (person) => person.name?.trim() || person.id.slice(0, 6)
function who(person) {
  if (person.kind === 'system') return state.t.system
  return person.kind === 'agent' ? `${nameOf(person)} (${state.t.agent})` : nameOf(person)
}

// Creation and editing are separate facts: the creator must never be paired with the last edit's time.
function activityOf(entry) {
  if (!entry) return []
  return [
    entry.createdBy && !entry.systemRole ? fmt(state.t.createdBy, { who: who(entry.createdBy), time: relativeTime(entry.createdAt) }) : relativeTime(entry.createdAt),
    entry.updatedAt && (entry.updatedBy || entry.createdAt && Date.parse(entry.updatedAt) > Date.parse(entry.createdAt))
      ? fmt(entry.updatedBy ? state.t.editedBy : state.t.editedAt, {
        who: entry.updatedBy ? who(entry.updatedBy) : '', time: relativeTime(entry.updatedAt),
      }) : '',
  ].filter(Boolean)
}

// F39 (L5) People read "周五聚餐吃什么", not "周五聚餐吃什么.dinner-vote.json": the host drops the suffix an App claims the
// file by (entry.displayName) and says which App (entry.claimedBy) — this page never reads suffixes itself. 「附件」 goes by
// its role (子文件夹): the folder gugu keeps for a chat's attachments, named in the person's language.
function shownName(entry) {
  if (entry.systemRole === 'attachments') return state.t.attachments
  return entry.displayName
}

// A file's mark: the icon the App that opens it declared for its kind (entry.claimedBy.icon, worked out by the host) —
// never the App's own icon (owner 10-17: a markdown file drawn as a folder); else the host's file tile (<gugu-file-mark>,
// the same as on its output cards), so a pdf, a clip and an archive are told apart at a glance. Hovered, it still says which App opens it.
function fileMark(entry) {
  const icon = entry.claimedBy?.icon
  if (icon) {
    const mark = Object.assign(document.createElement('img'), { className: 'file-mark', src: icon, alt: entry.claimedBy.name ?? '' })
    mark.title = entry.claimedBy.name
    return mark
  }
  // The full name (not displayName): its last suffix says the family.
  const mark = Object.assign(document.createElement('gugu-file-mark'), { className: 'file-mark' })
  mark.setAttribute('name', entry.name ?? '')
  if (entry.contentType) mark.setAttribute('mime', entry.contentType)
  mark.toggleAttribute('tile', true)
  if (entry.claimedBy) mark.title = entry.claimedBy.name
  // An image with a cloud copy: its picture, once it is on screen (until then, and if it cannot be read, its suffix).
  if (thumbHere(entry) && !fileUnavailable(entry)) thumbInto(mark, entry)
  return mark
}

// ─── thumbnails ─────────────────────────────────────────────────────────────
// An image is read as any image file is (files.open read-only, its blob), drawn small once, and kept for this page by
// its id and when it last changed; only the ones scrolled into view are read, a few at a time. A file kept on a machine is never
// read for its picture (that would upload it), nor one of a working copy on another machine (`wantsThumb`'s `far`): it
// keeps its suffix.
const farCopy = () => !!copyOf()?.deviceId || copyOf()?.thisMachine === false
const thumbHere = (entry) => wantsThumb(entry, inCopy(entry) && farCopy())

const thumbs = new Map() // `${id}:${updatedAt}` → Promise<object URL | null>
const thumbWaiting = []
let thumbsReading = 0
const thumbSeen = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((seen) => {
    for (const { isIntersecting, target } of seen) {
      if (!isIntersecting) continue
      thumbSeen.unobserve(target)
      target.thumbWanted?.()
    }
  }, { rootMargin: '200px' })
  : null

function thumbInto(el, entry) {
  if (!thumbSeen) return
  const key = `${entry.id}:${entry.updatedAt ?? ''}`
  const draw = (url) => {
    if (!url) return
    el.style.backgroundImage = `url("${url}")`
    el.classList.add('has-thumb')
  }
  el.thumbWanted = () => {
    if (!thumbs.has(key)) thumbs.set(key, new Promise((done) => {
      thumbWaiting.push(() => thumbOf(entry).then(done, () => done(null)))
      nextThumb()
    }))
    void thumbs.get(key).then(draw)
  }
  thumbSeen.observe(el)
}

function nextThumb() {
  while (thumbsReading < 3 && thumbWaiting.length) {
    thumbsReading++
    thumbWaiting.shift()().finally(() => {
      thumbsReading--
      nextThumb()
    })
  }
}

async function thumbOf(entry) {
  const file = await gugu.files.open(entry, { readOnly: true })
  try {
    const bitmap = await createImageBitmap(await file.blob())
    const scale = Math.min(1, 240 / Math.max(bitmap.width, bitmap.height))
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) })
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close?.()
    const small = await new Promise((done) => canvas.toBlob(done, 'image/webp', 0.85))
    return small ? URL.createObjectURL(small) : null
  } finally {
    file.close()
  }
}

// What the machine a project chat's file stays on says of it: which machine, that it is uploaded only when someone opens
// it, and whose file storage setting it follows.
function storedOnText(storedOn) {
  const t = state.t
  const machine = storedOn.machine ?? fmt(t.machineOf, { owner: storedOn.owner })
  return storedOn.mine ? fmt(t.storedOnMine, { machine }) : fmt(t.storedOnOther, { owner: storedOn.owner })
}

// A project chat's file that stays on its host machine (entry.storedOn): the machine, named, at the row's end; the rest
// on hover.
function storedOnMark(storedOn) {
  const mark = document.createElement('span')
  mark.className = 'file-host'
  mark.title = `${machineOf(storedOn)}\n${storedOnText(storedOn)}`
  const icon = document.createElement('gugu-icon')
  icon.setAttribute('name', 'server')
  icon.setAttribute('aria-hidden', 'true')
  mark.append(icon)
  // Whether it is on (storedOn.online; known for the reader's own machines): a dot, and the word on hover.
  if (storedOn.online !== undefined) {
    mark.dataset.online = String(storedOn.online)
    mark.title = `${machineOf(storedOn)} (${storedOn.online ? state.t.machineOnline : state.t.machineOffline}) — ${mark.title}`
  }
  mark.setAttribute('aria-label', mark.title)
  return mark
}

// A project file whose machine is off (as the list last read it), with no cloud copy to open meanwhile: it opens once the
// machine is back.
const offline = (entry) => entry.storedOn?.online === false && !entry.keep

// A press on a file: the host picks the App that opens it and says why if it cannot now. Whether the machine that keeps
// it is on is read afresh then, never from the list as it was loaded: the list is read again to show it.
async function navigate(delta) {
  try { return await gugu.navigation.go(delta) }
  catch (error) { showBanner(failureText(error), 'error', false, error); return false }
}
window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
  if (event.key !== '[' && event.key !== ']') return
  event.preventDefault()
  void navigate(event.key === '[' ? -1 : 1)
})
window.addEventListener('mouseup', (event) => {
  if (event.button !== 3 && event.button !== 4) return
  event.preventDefault()
  void navigate(event.button === 3 ? -1 : 1)
})

function openFile(entry, intent = 'navigate') {
  if (entry.storedOn) void refreshList()
  return openInHost(entry, false, intent)
}

// A read-only file (entry.readOnly): a lock at the row's end, what it means on hover.
function readOnlyMark() {
  const mark = Object.assign(document.createElement('span'), { className: 'file-lock', title: state.t.readOnlyFile })
  mark.setAttribute('aria-label', state.t.readOnly)
  const lock = document.createElement('gugu-icon')
  lock.setAttribute('name', 'lock')
  mark.append(lock)
  return mark
}

// A cloud copy kept for a while (entry.keep.expiresAt): how long it has left, faint (owner 10-28) — the day it goes on hover.
function keepMark(entry, now) {
  const left = timeLeft(entry.keep?.expiresAt, now)
  if (!left || Date.parse(entry.keep.expiresAt) - now.getTime() > 3 * 86400000) return null
  const t = state.t
  const mark = document.createElement('span')
  mark.className = 'file-keep'
  if (left.minutes !== undefined || left.hours !== undefined) mark.dataset.soon = ''
  mark.textContent = left.days !== undefined ? fmt(t.leftDays, { n: left.days }) : left.hours !== undefined ? fmt(t.leftHours, { n: left.hours }) : fmt(t.leftMinutes, { n: left.minutes })
  mark.title = fmt(t.clearsAt, { time: new Intl.DateTimeFormat(state.ctx?.locale || 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.keep.expiresAt)) })
  return mark
}

const unavailableReason = (entry) => unavailableState(entry) === 'unavailable' ? state.t.unavailableReason : state.t.cloudDeleted

// Say only the reason the service established. An unknown missing source is never called deleted or expired.
function expiredMark(entry) {
  if (!fileUnavailable(entry)) return null
  const mark = Object.assign(document.createElement('span'), { className: 'file-keep', textContent: state.t[unavailableState(entry)] })
  mark.dataset.expired = ''
  mark.title = Number.isFinite(Date.parse(entry.expiredAt ?? '')) && unavailableState(entry) === 'expired'
    ? fmt(state.t.expiredAt, { time: new Intl.DateTimeFormat(state.ctx?.locale || 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.expiredAt)) })
    : unavailableReason(entry)
  return mark
}

// When, as a list says it: the time today (and yesterday, under its own heading), the day this year, the date before.
function whenOf(iso, now) {
  const at = new Date(iso ?? '')
  if (!Number.isFinite(at.getTime())) return ''
  const locale = state.ctx?.locale || 'en'
  const section = sectionOf(iso, now)
  if (section.kind === 'today') return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(at)
  if (section.kind === 'yesterday') {
    const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(at)
    return state.sort === 'recent' ? clock : `${state.t.yesterday} ${clock}`
  }
  return new Intl.DateTimeFormat(locale, at.getFullYear() === now.getFullYear() ? { month: 'numeric', day: 'numeric' } : { dateStyle: 'medium' }).format(at)
}

// Narrow rows show the modified time; the same rows add a size column where wide. Activity stays in hover and Details.
function metaOf(entry, now) {
  const cells = []
  if (isFolder(entry)) {
    // A chat folder already read counts what it holds here, kept current by its changes; one not entered yet says the
    // count its list came with (entry.childCount). A computer's folders are read one at a time and come with none: a count
    // only for those already entered would come and go.
    // The list counts up to 1000: 1000 there means 1000 or more.
    const n = inCopy(entry) ? undefined : state.listed.has(entry.id) && !state.more.has(entry.id) ? inside(entry.id).filter(visibleEntry).length
      : entry.childCount >= 1000 ? '999+' : entry.childCount
    if (n !== undefined) cells.push(['size', counted('items', { n })])
  } else {
    const when = whenOf(changedAt(entry), now)
    if (when) cells.push(['when', when])
    const size = sizeOf(entry.size)
    if (size) cells.push(['size', size])
  }
  return cells
}

// What a working copy's file or folder is not there any more under: its entries, and the folders read below it; the folder
// it went to, when read before, is read anew.
function readAgain(entry, into) {
  const below = `${entry.id}/`
  state.entries = state.entries.filter((e) => e.id !== entry.id && !e.id.startsWith(below))
  for (const folder of [...state.listed]) if (folder === entry.id || folder.startsWith(below)) state.listed.delete(folder)
  return into !== undefined && state.listed.has(into) ? listFolder(into, true) : undefined
}

const fileTip = (entry) => fileUnavailable(entry) ? `${pathOf(entry)}\n${unavailableReason(entry)}` : [
  pathOf(entry), ...activityOf(entry), sizeOf(entry.size), entry.storedOn ? machineOf(entry.storedOn) : '',
  entry.keep ? entry.keep.expiresAt ? state.t.keepTemporary : state.t.keepPermanent : '',
].filter(Boolean).join(state.t.metadataSeparator)

function listItem(entry, now = new Date(Date.now())) {
  const li = document.createElement('li')
  li.className = 'file'
  li.dataset.id = entry.id
  li.setAttribute('role', 'option')
  li.setAttribute('aria-selected', String(state.current?.entry.id === entry.id))
  if (entry.gitStatus) li.dataset.git = entry.gitStatus
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'file-open'
  const title = document.createElement('span')
  title.className = 'file-title'
  const name = document.createElement('span')
  name.className = 'file-name'
  name.textContent = shownName(entry)
  const folder = isFolder(entry)
  if (folder) {
    li.dataset.folder = ''
    if (entry.systemRole) li.dataset.system = entry.systemRole
    open.append(folderMark())
  } else {
    open.append(fileMark(entry))
  }
  title.append(name)
  if (entry.symlink) {
    const link = Object.assign(document.createElement('span'), { className: 'file-link', textContent: '↗', title: state.t.symlink })
    link.setAttribute('aria-label', state.t.symlink)
    title.append(link)
  }
  if (inCopy(entry) && entry.name.startsWith('.')) li.dataset.dotfile = ''
  // The whole name — suffix included — stays one hover (and the details) away; where it is, when the list is a search.
  open.title = folder ? pathOf(entry) : fileTip(entry)
  const meta = document.createElement('span')
  meta.className = 'file-meta'
  for (const [cell, text] of metaOf(entry, now)) {
    const span = Object.assign(document.createElement('span'), { className: 'file-cell', textContent: text })
    span.dataset.cell = cell
    meta.append(span)
  }
  if (!folder) meta.title = fileUnavailable(entry) ? unavailableReason(entry) : activityOf(entry).join(state.t.metadataSeparator)
  open.append(title)
  const where = state.filter.trim() && entry.parentId ? pathOf(entry).split('/').slice(0, -1).join('/') : ''
  if (where) meta.prepend(Object.assign(document.createElement('span'), { className: 'file-path', textContent: where }))
  open.append(meta)
  markOpened(li)
  open.onclick = (event) => (folder ? enterFolder(entry.id) : pressFile(entry, event))
  open.onauxclick = (event) => { if (!folder && event.button === 1) { event.preventDefault(); pressFile(entry, event) } }
  if (!folder) pickable(li, entry)
  if (offline(entry)) li.dataset.offline = ''
  if (fileUnavailable(entry)) li.dataset.expired = ''
  // Files carry the same resource link outside this App; folder moves stay inside it.
  const drag = (text, isLink) => {
    if (touchPane?.matches) return
    li.draggable = true
    li.addEventListener('dragstart', (event) => {
      state.dragging = entry
      event.dataTransfer?.setData('text/plain', text)
      if (isLink) event.dataTransfer?.setData('text/uri-list', text)
      // Into a session's composer or terminal: the path where its agent runs, as the host's own drags carry it.
      if (entry.absolutePath && entry.workspaceId) {
        event.dataTransfer?.setData('application/x-emdash-workspace-file', JSON.stringify({ projectId: entry.projectId, workspaceId: entry.workspaceId, targetPath: entry.absolutePath, ...(folder ? { directory: true } : {}) }))
        event.dataTransfer?.setData('text/plain', entry.absolutePath)
      }
    })
    li.addEventListener('dragend', () => (state.dragging = null))
  }
  if (folder) {
    if (canWriteHere() && !entry.systemRole) drag(entry.name, false)
  } else if (inCopy(entry)) {
    drag(entry.id, false)
  } else {
    // DataTransfer is writable only during dragstart, before any asynchronous host answer.
    void gugu.linkTo({ kind: 'file', file: entry }).then((link) => drag(link, true))
      .catch((error) => showBanner(failureText(error), 'error', false, error))
  }
  if (folder) dropOnto(li, entry.id)
  // At the row's end: how long its cloud copy has left, and the machine it stays on.
  li.append(open)
  // Above the working copy every file is read-only and the path line says so once (`@@@above-the-copy`): no lock per row.
  const marks = [entry.readOnly && !outsideFolder(entry.id) ? readOnlyMark() : null, expiredMark(entry) ?? keepMark(entry, now), entry.storedOn ? storedOnMark(entry.storedOn) : null].filter(Boolean)
  if (marks.length) {
    const box = Object.assign(document.createElement('span'), { className: 'file-marks' })
    box.append(...marks)
    title.append(box)
  }
  fileMenu(li, open, entry)
  return li
}

// A cell of the grid (images and videos): its picture — or its suffix, large — with its name under it; how long its cloud
// copy has left in a corner; the same context menu as its row.
function gridItem(entry, now) {
  const li = document.createElement('li')
  li.className = 'file cell'
  li.dataset.id = entry.id
  li.setAttribute('role', 'option')
  li.setAttribute('aria-selected', 'false')
  markOpened(li)
  if (offline(entry)) li.dataset.offline = ''
  if (fileUnavailable(entry)) li.dataset.expired = ''
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'file-open'
  open.title = fileTip(entry)
  const mark = fileMark(entry)
  mark.classList.add('cell-picture')
  if (/^video\//i.test(entry.contentType || '')) {
    mark.textContent = ''
    const play = document.createElement('gugu-icon')
    play.setAttribute('name', 'play')
    play.className = 'cell-play'
    mark.append(play)
  }
  open.append(mark, Object.assign(document.createElement('span'), { className: 'file-name', textContent: shownName(entry) }))
  open.onclick = (event) => pressFile(entry, event)
  open.onauxclick = (event) => { if (event.button === 1) { event.preventDefault(); pressFile(entry, event) } }
  li.append(open)
  pickable(li, entry)
  const keep = expiredMark(entry) ?? keepMark(entry, now)
  if (keep) li.append(Object.assign(keep, { className: `${keep.className} cell-keep` }))
  if (entry.storedOn) li.append(Object.assign(storedOnMark(entry.storedOn), { className: 'file-host cell-host' }))
  fileMenu(li, open, entry)
  return li
}

// File rows and grid cells use the page's existing menu, with the same actions and permission checks.
// Whether this person may delete a file, asked as its menu opens (a list does not carry it: a whole folder's answer cost
// seconds before its first row). One answer per content of the entry: a change to it (its updatedAt) is asked again.
const deletable = new Map() // `${id}:${updatedAt}` → Promise<boolean>
const deletableSaid = new Map() // the same key → the answer, once it is back
const deletableKey = (entry) => `${entry.id}:${entry.updatedAt}`
function mayDelete(entry) {
  if (!canWriteHere(entry) || entry.systemRole) return Promise.resolve(false)
  const key = deletableKey(entry)
  if (!deletable.has(key)) {
    deletable.set(key, gugu.files.canDelete([entry]).then(([yes]) => {
      deletableSaid.set(key, yes === true)
      return yes === true
    }, () => { deletable.delete(key); return false }))
  }
  return deletable.get(key)
}

// @@@file-menu - Every menu of one file or folder is this one table (owner 11-21): a row's right-click, long-press and
// ⋯, and an open file's ⋯. Its rows go in order of use, and the rare ones say `fold`; the host lays the menu out by its
// one menu rule (session/shared/menu-table.ts @@@menu-order, API 61): `fold` rows under 更多, the destructive one last.
// An entry point only leaves rows out, each with its reason (`head`: the open file's ⋯). Where to open is one row,
// 打开方式 ›; a submenu left with one row is shown in its place, named by that row's `alone`. How long the cloud copy is
// kept is set in the details (showDetails), not here.
function fileMenuItems(target, entry, { canDelete = false, head = false } = {}) {
  const t = state.t
  const folder = isFolder(entry)
  const copy = inCopy(entry)
  const writable = canRename(entry)
  const touch = !!touchPane?.matches
  const failed = (error) => showBanner(failureText(error), 'error', false, error)
  const copied = (text) => gugu.clipboard.writeText(text).then(() => showBanner(t.copied, 'info'), failed)
  // The keys a row of the list answers to (fileMenu's keydown); the open file's ⋯ has no row.
  const key = (hotkey) => (head ? {} : { hotkey })
  const openIn = [
    // A new tab or beside: a phone has neither; the open file's ⋯ shows the file already, here.
    ...(folder || touch || head ? [] : [
      { text: t.openNewTab, hotkey: 'Mod+Click', run: () => openFile(entry, 'newTab') },
      { text: t.openBeside, hotkey: 'Alt+Click', run: () => openFile(entry, 'beside') },
    ]),
    // Another App: a file's, not a folder's.
    ...(folder ? [] : [{ separator: true }, { text: t.anotherApp, alone: t.openWith, run: () => openInHost(entry, true) }]),
    // A folder's programs are the project's (VS Code, Finder, the terminal…). A file's are the system's for that file: the
    // host adds them here and runs them (folder-file-actions.ts @@@one-open-in), for a chat's file and a working copy's alike.
    ...(folder && copy && onThisComputer() && !touch ? [{ separator: true }, ...openInPrograms(entry)] : []),
  ]
  return [
    // Open: what a file is right-clicked for most. Left out of the open file's ⋯: it is open.
    ...(head ? [] : [{ text: t.open, run: () => (folder ? enterFolder(entry.id) : openFile(entry)) }]),
    // A chat folder's folder has nowhere else to open.
    ...(openIn.some((row) => !row.separator) ? [{ text: t.openIn, children: openIn, desktopId: 'open-in' }] : []),
    // Where it came from: only a file a message carried.
    ...(entry.sourceMessageIds?.length ? [{ text: t.showInChat, run: () => showSource(entry.sourceMessageIds.at(-1)) }] : []),
    // A read-only file's way to change: a writable copy of it, opened in a new tab.
    ...(copiesToChange(entry) ? [{ text: t.writableCopy, run: () => writableCopyOf(entry) }] : []),
    // A working copy's folder makes and uploads into itself.
    ...(folder && copy && canWriteHere() && !head ? [{ text: t.new, children: makeHereItems(() => enterFolder(entry.id)) }] : []),
    // Forward and Download: daily sharing. A chat folder's folder has neither; a working copy's sends to a chat.
    ...(!folder && canForward() ? [{ text: copy ? t.sendToChat : t.forward, run: () => forwardEntries([entry]) }] : []),
    ...(!folder || copy ? [{ text: t.download, desktopId: 'download', run: () => downloadEntry(entry) }] : []),
    // No link names a working copy's file: it goes by its path (Copy ›).
    ...(!folder && !copy && !(touch && head) ? [{ text: t.copyLink, run: () => copyLink(entry) }] : []),
    ...(copy ? [{ text: t.copy, children: [
      ...(folder || entry.type === 'binary' ? [] : [{ text: t.copyContent, run: () => copyContent(entry, copied) }]),
      ...(absolutePathOf(entry) ? [{ text: t.copyPath, run: () => copied(absolutePathOf(entry)) }] : []),
      { text: t.copyRelativePath, run: () => copied(entry.id) },
    ] }] : []),
    // 更多 — Rename and Move: once in a file's life. A working copy has no Move (its files move with git).
    ...(writable ? [{ text: t.rename, fold: true, ...key('F2'), run: () => startRename(target, entry) },
      ...(copy ? [] : [{ text: t.move, fold: true, run: () => showMoveDialog(entry) }])] : []),
    // 更多 — Select and Details: rows of the list; the open file's ⋯ has no list beside it.
    ...(folder || head ? [] : [
      { text: t.pick, fold: true, run: () => { state.selecting = true; pick(entry.id, 'toggle') } },
      { text: t.details, fold: true, run: () => showDetails(entry) },
    ]),
    // 更多, last — Delete: destructive, asks first.
    ...(writable && canDelete ? [{ ...removeItem(entry), fold: true, ...key('Delete') }] : []),
  ]
}

// Delete, as the menu and the Delete key offer it: it asks first (toggleMenu shows `ask`).
function removeItem(entry) {
  const t = state.t
  const folder = isFolder(entry)
  return { text: t.remove, run: () => removeFile(entry), ask: inCopy(entry) ? fmt(t.confirmRemoveCopy, { name: entry.name })
    : folder && !knownBelow(entry.id) ? t.confirmRemoveFolderAll : folder && under(entry.id).length ? counted('confirmRemoveFolder', { n: under(entry.id).length }) : t.confirmRemove }
}

// 「用 VS Code、访达、终端打开」: this computer's programs for a folder, each drawn with its icon (the row's `program`). A working
// copy's folder has them, and so does a project's folder itself: its row where one is picked, the top of the path, the list's
// empty space. A file's programs are the host's (fileMenuItems).
let openInApps = []
const onThisComputer = (copy = copyOf()) => !!copy?.root && copy.thisMachine !== false
// Asked again with each context and after each open (the program last used comes first); main keeps the scan of what is installed.
const hearOpenInApps = () => {
  if (!gugu.files.openInApps || !(onThisComputer() || chatFolders().some((folder) => folder.thisMachine))) return
  gugu.files.openInApps().then((apps) => { openInApps = apps }, (error) => showBanner(failureText(error), 'error', false, error))
}
function openInPrograms(ref) {
  if (touchPane?.matches) return []
  const failed = (error) => showBanner(failureText(error), 'error', false, error)
  return openInApps.map((app) => ({ text: app.label, program: app.id, run: () => gugu.files.openIn(ref, app.id).then(hearOpenInApps, failed) }))
}
const openInItems = (ref) => (openInApps.length && !touchPane?.matches ? [{ text: state.t.openIn, children: openInPrograms(ref) }] : [])
const openInActions = (entry) => (onThisComputer() ? openInItems(entry) : [])
// A working copy's own folder is named `.` there (files.openIn).
const folderOpenIn = (workspace) => openInItems({ workspace, id: '.' })

// Asked again with each context: the terminal switch and a machine's link change.
function hearTerminalOffers() {
  const ctx = state.ctx
  const ask = gugu.files.terminalOffer
  const folders = ask && !ctx?.workspace && !touchPane?.matches ? chatFolders(ctx) : []
  if (!folders.length && !state.terminalOffers.size) return
  Promise.all(folders.map((folder) => ask({ workspace: folder.workspace }).then((offer) => [folder.workspace, offer])))
    .then((offers) => { if (state.ctx === ctx) state.terminalOffers = new Map(offers.filter(([, offer]) => offer)) },
      (error) => showBanner(failureText(error), 'error', false, error))
}
function terminalItems(workspace) {
  const offer = state.terminalOffers.get(workspace)
  if (!offer) return []
  return [{ text: state.t.openTerminal, fold: true, ...(offer.ok ? {} : { disabled: true, title: offer.reason }), run: () => gugu.files.openTerminal({ workspace }) }]
}

const COPY_CONTENT_MAX_BYTES = 10 * 1024 * 1024
async function copyContent(entry, copied) {
  if (entry.size > COPY_CONTENT_MAX_BYTES) return showBanner(state.t.tooLargeToCopy, 'error')
  try {
    const file = await gugu.files.open(entry, { readOnly: true })
    try {
      await copied(await (await file.blob()).text())
    } finally {
      file.close()
    }
  } catch (error) {
    showBanner(failureText(error), 'error', false, error)
  }
}

// In a working copy: what is made and uploaded, into the folder on screen.
const makeHereItems = (then = () => {}) => [
  { text: state.t.newFile, run: () => { then(); startCreate('file') } },
  { text: state.t.newFolder, run: () => { then(); startCreate('folder') } },
  { text: state.t.upload, disabled: state.uploading, run: () => { then(); pickUpload() } },
]

// Preserve the existing immediate-open and per-content deletion authorization for both entry points.
function showFileMenu(anchor, entry, items, context = {}) {
  const said = deletableSaid.get(deletableKey(entry))
  // Every file's menu is the host's file menu too: it resolves the file (a chat's for the signed-in reader, a working copy's
  // on this computer) and adds where it opens outside gugu, its folder and its copies (folder-file-actions.ts @@@one-open-in).
  const fileRow = !touchPane?.matches && !isFolder(entry) ? entry : undefined
  toggleMenu(anchor, items(said === true), { ...context, entry, fileRow })
  const opened = state.menuOpened
  if (said === undefined) {
    void mayDelete(entry).then((yes) => {
      if (!yes || state.menuAnchor !== anchor || state.menuOpened !== opened) return
      closeMenu()
      toggleMenu(anchor, items(true), { ...context, entry, fileRow })
    })
  }
}

const canRename = (entry) => canWriteHere(entry) && !entry.systemRole && !(state.current?.entry.id === entry.id && state.current.file.readOnly)

// Only a plain mouse click on an editable name waits for a second click. A new gesture cancels that open.
let openingName
function editFileName(li, open, entry) {
  const name = open.querySelector('.file-name')
  const plain = (event) => !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    && !state.selecting && !state.picked.size && !touchPane?.matches && event.pointerType !== 'touch' && canRename(entry)
  name.onclick = (event) => {
    if (!event.detail || !plain(event)) return
    event.stopPropagation()
    clearTimeout(openingName)
    openingName = setTimeout(() => { if (name.isConnected && !state.ctx.file) pressFile(entry) }, 350)
  }
  name.ondblclick = (event) => {
    if (!plain(event)) return
    clearTimeout(openingName)
    startRename(li, entry)
  }
}

function fileMenu(li, open, entry) {
  if (!isFolder(entry)) editFileName(li, open, entry)
  const show = (point) => {
    const picked = !isFolder(entry) && state.picked.size
    const context = { point, entry: picked ? null : entry, selection: picked }
    if (picked) return toggleMenu(open, [...pickedActions(), { separator: true }, { text: state.t.pickCancel, run: clearPicks }], context)
    showFileMenu(open, entry, (yes) => fileMenuItems(li, entry, { canDelete: yes }), context)
  }
  let timer = null
  let held = false
  let from = null
  const cancel = () => { clearTimeout(timer); timer = null }
  li.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    const holding = timer !== null
    cancel()
    if (!held) {
      held = holding
      show({ x: event.clientX, y: event.clientY })
    }
  })
  li.addEventListener('keydown', (event) => {
    if (event.target.closest('input, textarea')) return
    if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
      event.preventDefault()
      show()
    } else if (state.picked.size <= 1 && canWriteHere() && !entry.systemRole) {
      if (event.key === 'F2') { event.preventDefault(); startRename(li, entry) }
      if (event.key === 'Delete' || event.key === 'Backspace' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        void mayDelete(entry).then((yes) => {
          if (!yes) return
          const remove = removeItem(entry)
          toggleMenu(open, [{ text: remove.ask, danger: true, run: remove.run }], { entry })
        })
      }
    }
  })
  open.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch') return
    cancel()
    held = false
    from = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
    timer = setTimeout(() => { timer = null; if (li.isConnected) { held = true; show({ x: from.x, y: from.y }) } }, 500)
  })
  open.addEventListener('pointermove', (event) => {
    if (from && (Math.abs(event.clientX - from.x) > 8 || Math.abs(event.clientY - from.y) > 8)) cancel()
  })
  open.addEventListener('pointerup', cancel)
  open.addEventListener('pointercancel', () => { cancel(); held = false })
  open.addEventListener('click', (event) => {
    if (event.detail > 0 && event.pointerId === from?.pointerId) cancel()
    if (!held) return
    held = false
    event.stopImmediatePropagation()
    event.preventDefault()
  }, true)
}

async function keepAs(entry, how) {
  hideBanner()
  try {
    await gugu.files.keep(entry, how)
  } catch (error) {
    showBanner(error.code === 'denied' ? state.t.keepNotMine : error.code === 'invalid' ? state.t.keepNone : failureText(error), 'error')
  }
  await refreshList()
}

// 「转发」 (API 23): the host's forward page — the person picks the chats there, each gets a file card per file, by reference.
// A host before it has no files.forward: the item is not offered rather than offered and refused.
const canForward = () => typeof gugu.files.forward === 'function'
async function forwardEntries(entries, then) {
  // A working copy's file is read before the page opens, from a machine that may be far.
  const row = entries.some(inCopy) ? transferRow(state.t.forwardReading, entries[0].name) : null
  try {
    await (row ? gugu.files.forward(entries, { onProgress: row.progress, signal: row.signal }) : gugu.files.forward(entries))
    then?.()
  } catch (error) {
    if (row?.signal.aborted) return
    const name = entries[0].name
    showBanner(machineSays(error) ? fmt(state.t.forwardFailed, { name, e: machineSays(error) }) : error.code === 'too-large' ? fmt(state.t.forwardTooLarge, { name }) : error.code === 'content-changed' ? fmt(state.t.forwardChanging, { name }) : failureText(error), 'error')
  } finally {
    row?.done()
  }
}

async function downloadEntry(entry) {
  if (fileUnavailable(entry)) return showBanner(unavailableReason(entry), 'info')
  hideBanner()
  const row = inCopy(entry) ? transferRow(state.t.downloading, entry.name) : null
  try {
    const saved = await (row ? gugu.files.download(entry, { onProgress: row.progress, signal: row.signal }) : gugu.files.download(entry)) // false: the person cancelled the save dialog, nothing to say
    if (saved?.skipped) showBanner(counted('savedSkipped', { name: entry.name, n: saved.skipped.length, names: saved.skipped.join(', ') }), 'info')
    else if (row && saved) showBanner(fmt(state.t.saved, { name: entry.name }), 'info')
  } catch (error) {
    if (!row?.signal.aborted) showBanner(failureText(error), 'error', false, error)
  } finally {
    row?.done()
  }
}

// One line under the list per transfer of a working copy's: real progress, and a way to stop it. Drawn at its first progress
// (a download waits on the person's save dialog first).
function transferRow(template, name) {
  const stop = new AbortController()
  const started = Date.now()
  const li = Object.assign(document.createElement('div'), { className: 'transfer-row' })
  const text = document.createElement('span')
  const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: state.t.cancel, onclick: () => stop.abort() })
  li.append(text, ' ', cancel)
  return {
    signal: stop.signal,
    progress(done, total, shown = name) {
      if (!li.isConnected) {
        $('transfer').append(li)
        $('transfer').hidden = false
      }
      text.textContent = fmt(template, { name: shown, done: sizeOf(done) || '0', total: sizeOf(total) || '0', speed: sizeOf(Math.round(done / Math.max((Date.now() - started) / 1000, 0.001))) || '0' })
    },
    done() {
      li.remove()
      $('transfer').hidden = !$('transfer').childElementCount
    },
  }
}

function showSource(messageId) {
  gugu.showMessage(messageId).catch((error) => showBanner(error.code === 'not-found' ? state.t.sourceGone : failureText(error), 'error'))
}

// A link to the file, or to its lines (`at`, a reading block's: the pill's own place).
async function copyLink(entry, at) {
  try {
    await gugu.clipboard.writeText(await gugu.linkTo(at ? { kind: 'file', file: entry, at } : { kind: 'file', file: entry }))
    showBanner(state.t.linkCopied, 'info')
  } catch (error) {
    showBanner(failureText(error), 'error', false, error)
  }
}

// A file manager: a click hands the file to the host, which picks the App that opens it — the most specific
// claim in the chat, or the person's "always use it" (真源 §2.6). When that is this App (.md, plain .json)
// the host hands the file back as context.file and applyContext opens it; nothing opens inline on a click.
// `ask`: "Open with another App" — the host's picker, every App that opens this file, this one included.
async function openInHost(entry, ask = false, intent = 'navigate') {
  if (fileUnavailable(entry)) return showBanner(unavailableReason(entry), 'info')
  const image = !ask && intent === 'navigate' && /^image\//i.test(entry.contentType || '')
  if (image && state.openingImage?.id === entry.id) return
  const attempt = image ? { id: entry.id } : undefined
  state.openingImage = attempt
  for (const li of $('file-list').querySelectorAll('li[data-id]')) markOpened(li)
  try {
    const viewState = { root: state.root, folder: state.folder, filter: state.filter, kind: state.kind, sort: state.sort, filters: state.filters, picked: [...state.picked], selecting: state.selecting, pickFrom: state.pickFrom, scrollTop: $('file-list').scrollTop }
    if (inWorkspace() && !state.ctx.workspace) viewState.workspace = copyOf().id
    await gugu.files.openWith(entry, { intent, viewState, ...(ask ? { ask: true } : {}), ...(ask ? {} : viewedWith(entry)) })
  } catch (error) {
    if (!attempt || state.openingImage === attempt) showBanner(failureText(error), 'error', false, error)
  } finally {
    if (attempt && state.openingImage === attempt) {
      state.openingImage = undefined
      for (const li of $('file-list').querySelectorAll('li[data-opening]')) markOpened(li)
    }
  }
}

// An image opens in the host's image viewer (API 57): the images on screen with it, in the order drawn, to page through,
// and where its picture is, to open from and close back to.
function viewedWith(entry) {
  if (!/^image\//i.test(entry.contentType || '')) return {}
  const byId = new Map(state.entries.map((e) => [e.id, e]))
  const among = state.order.map((id) => byId.get(id)).filter((e) => e && !isFolder(e) && /^image\//i.test(e.contentType || '') && !fileUnavailable(e))
  const mark = [...$('file-list').querySelectorAll('li[data-id]')].find((li) => li.dataset.id === entry.id)?.querySelector('.file-mark')
  const box = mark?.getBoundingClientRect()
  return { ...(among.length > 1 ? { among } : {}), ...(box && box.width > 0 ? { origin: { x: box.x, y: box.y, width: box.width, height: box.height } } : {}) }
}

// A chat document needs a text suffix. Keep its format for a bare stem; leave explicit names to the host.
function documentName(name, entry) {
  if (!name || name.includes('.')) return name
  if (!entry) return name + '.md'
  if (inCopy(entry) || !['text', 'json'].includes(entry.type)) return name
  const dot = entry.name.lastIndexOf('.')
  return name + (dot > 0 ? entry.name.slice(dot) : entry.suffix ?? '')
}

function startRename(li, entry) {
  if (li.querySelector('.rename-input')) return
  const heading = li === $('doc-title')
  const handed = state.ctx.file?.id
  // Dragging in the field selects its text: the row is not dragged meanwhile.
  li.draggable = false
  const input = document.createElement('input')
  input.className = 'rename-input'
  input.setAttribute('aria-label', state.t.rename)
  input.value = entry.name
  // The row keeps its mark: what is being named stays recognisable.
  const mark = heading ? null : li.querySelector('.file-mark')
  li.replaceChildren(...(mark ? [mark, input] : [input]))
  input.focus()
  input.select()
  let done = false
  const finish = async (commit) => {
    if (done) return
    done = true
    input.blur()
    const typed = input.value.trim()
    const name = documentName(typed, entry)
    const stillHere = () => input.isConnected && handed === state.ctx.file?.id
    let renamed
    if (commit && name && name !== entry.name) {
      hideBanner()
      try {
        renamed = await gugu.files.rename(entry, name)
      } catch (error) {
        if (!stillHere()) return
        showBanner(error.code === 'name-taken' ? fmt(state.t.nameTaken, { name: typed }) : failureText(error), 'error', false, error)
        if (heading) {
          done = false
          input.setAttribute('aria-invalid', 'true')
          input.focus()
          return
        }
      }
    }
    if (!stillHere()) return
    if (heading) {
      // A file opened on its own need not appear in the first page of the root folder.
      if (state.shown?.id !== entry.id) return
      const shown = renamed ?? state.shown
      li.textContent = shown.name
      if (state.current?.entry.id === entry.id) state.current.entry = shown
      return showEntry(shown)
    }
    if (renamed && !inCopy(entry)) return heard({ kind: 'entries', entries: [renamed], gone: [] })
    if (renamed) readAgain(entry)
    await refreshList()
  }
  input.onkeydown = (event) => {
    if (event.key === 'Escape') event.stopPropagation()
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') finish(true)
    if (event.key === 'Escape') finish(false)
  }
  input.oninput = () => input.removeAttribute('aria-invalid')
  input.onblur = () => finish(!input.hasAttribute('aria-invalid'))
}

// The new folder is named immediately; a document waits for the person's name.
function freeName(template) {
  const taken = new Set(inside(state.folder).map((e) => e.name.toLocaleLowerCase()))
  let name = template
  for (let n = 2; taken.has(name.toLocaleLowerCase()); n++) name = `${template} ${n}`
  return name
}

// 子文件夹: a new folder in the one on screen, named straight away (its name field open on its row).
async function createFolder() {
  hideBanner()
  try {
    const shown = state.folder ? state.entries.find((e) => e.id === state.folder) : null
    const here = shown ? pathOf(shown) : ''
    const entry = await gugu.files.mkdir({ chat: state.ctx.chat.id, path: here ? `${here}/${freeName(state.t.newFolderName)}` : freeName(state.t.newFolderName) })
    await refreshList()
    const li = $('file-list').querySelector(`[data-id="${CSS.escape(entry.id)}"]`)
    if (li) startRename(li, state.entries.find((e) => e.id === entry.id) ?? entry)
  } catch (error) {
    showBanner(failureText(error), 'error', false, error)
  }
}

// New document or working copy entry: nothing is made until it has its name.
// A row at the top with a field; Enter makes it, Esc leaves nothing. A name refused stays in the field to be changed.
function startCreate(kind) {
  hideBanner()
  const li = Object.assign(document.createElement('li'), { className: 'file is-new' })
  const input = Object.assign(document.createElement('input'), { className: 'rename-input' })
  const doc = kind === 'document'
  const place = { ...rootPlace(), ...(state.folder ? { folder: state.folder } : {}) }
  input.setAttribute('aria-label', doc ? state.t.newDoc : kind === 'folder' ? state.t.newFolder : state.t.newFile)
  if (doc) input.placeholder = state.t.newName
  li.append(...(kind === 'folder' ? [folderMark()] : []), input)
  $('files-empty').hidden = true
  $('file-list').prepend(li)
  input.focus()
  let busy = false
  const finish = async (commit) => {
    if (busy) return
    const name = input.value.trim()
    if (!commit || !name) {
      busy = true
      input.blur()
      return renderList()
    }
    if (name === '.' || name === '..' || /[\\/]/.test(name)) {
      input.setAttribute('aria-invalid', 'true')
      return showBanner(state.t.invalidName, 'error')
    }
    busy = true
    hideBanner()
    try {
      let entry
      if (doc) entry = await gugu.files.create({ ...place, name: documentName(name) }, /\.json$/i.test(name) ? {} : '')
      else if (kind === 'folder') await gugu.files.mkdir({ workspace: place.workspace, path: place.folder ? `${place.folder}/${name}` : name })
      else [entry] = await gugu.files.upload(place, new File([], name))
      if (doc && !input.isConnected) return
      input.blur()
      if (doc) {
        heard({ kind: 'entries', entries: [entry], gone: [] })
        return openInHost(entry)
      }
      await refreshList()
      if (entry) await openInHost(entry)
    } catch (error) {
      if (!input.isConnected) return
      busy = false
      input.setAttribute('aria-invalid', 'true')
      input.focus()
      showBanner(error.code === 'name-taken' ? fmt(state.t.nameTaken, { name }) : failureText(error), 'error', false, error)
    }
  }
  input.onkeydown = (event) => {
    event.stopPropagation()
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') void finish(true)
    if (event.key === 'Escape') void finish(false)
  }
  input.onblur = () => { if (doc || !input.hasAttribute('aria-invalid')) void finish(!doc) }
}

// The computer's files coming in by the page's own picker or a drop: File objects, sent in parts with real progress.
const pickInput = () => {
  const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true })
  input.onchange = () => void uploadToCopy([...input.files].map((file) => ({ file, path: file.name })), state.folder ?? '')
  return input
}
// @@@pick-gesture: Upload is picked in the host's menu, and the host lends this page the person's gesture as it answers
// (app-context-menu.ts runs `executeJavaScript('0', true)` first), so the file input opens even when the menu stayed open a while.
const pickUpload = () => pickInput().click()

const droppingFiles = (event) => inWorkspace() && canWriteHere() && !state.dragging && !!event.dataTransfer?.types.includes('Files')

// A drop is read at once (the browser takes its items back when the event is over): a folder comes with all that is in it.
function uploadDropped(transfer, folder) {
  const roots = [...transfer.items].filter((item) => item.kind === 'file').map((item) => item.webkitGetAsEntry()).filter(Boolean)
  const walk = async (entry, at, files, folders) => {
    const here = at ? `${at}/${entry.name}` : entry.name
    if (entry.isFile) return files.push({ file: await new Promise((yes, no) => entry.file(yes, no)), path: here })
    folders.push(here)
    const reader = entry.createReader()
    for (let batch; (batch = await new Promise((yes, no) => reader.readEntries(yes, no))).length;) {
      for (const child of batch) await walk(child, here, files, folders)
    }
  }
  return (async () => {
    const files = [], folders = []
    try {
      for (const root of roots) await walk(root, '', files, folders)
    } catch (error) {
      return showBanner(failureText(error), 'error', false, error)
    }
    await uploadToCopy(files, folder, folders)
  })()
}

// Into a working copy's folder: its folders first, one file after another. A name already there is asked once for all of them.
async function uploadToCopy(files, folder, folders = []) {
  const t = state.t
  const workspace = copyOf().id
  const row = transferRow(t.uploading, '')
  const under = (path) => (folder ? `${folder}/${path}` : path)
  const total = files.reduce((sum, { file }) => sum + file.size, 0)
  let sentBefore = 0
  let answer = null
  hideBanner()
  state.uploading = true
  try {
    for (const path of folders) {
      await gugu.files.mkdir({ workspace, path: under(path) }).catch((error) => { if (error.code !== 'name-taken') throw error })
    }
    for (const { file, path } of files) {
      const named = new File([file], path.slice(path.lastIndexOf('/') + 1))
      const dir = under(path).split('/').slice(0, -1).join('/')
      const send = (replace) => gugu.files.upload({ workspace, ...(dir ? { folder: dir } : {}) }, named, {
        replace,
        signal: row.signal,
        onProgress: (sent) => row.progress(sentBefore + sent, total, path),
      })
      try {
        await send(answer === 'replace')
      } catch (error) {
        if (error.code !== 'name-taken' || answer) throw error
        answer = await askReplace(path)
        if (answer === 'replace') await send(true)
      }
      sentBefore += file.size
    }
    if (!row.signal.aborted) showBanner(fmt(t.uploaded, { name: files.length === 1 ? files[0].path : String(files.length) }), 'info')
  } catch (error) {
    if (!row.signal.aborted) showBanner(failureText(error), 'error', false, error)
  } finally {
    row.done()
    state.uploading = false
    await refreshList()
  }
}

function askReplace(name) {
  const t = state.t
  return new Promise((resolve) => {
    const answered = (how) => () => {
      $('conflicts').hidden = true
      resolve(how)
    }
    const li = Object.assign(document.createElement('li'), { className: 'conflict' })
    li.append(Object.assign(document.createElement('span'), { textContent: fmt(t.replaceAsk, { name }) }))
    const actions = Object.assign(document.createElement('div'), { className: 'conflict-actions' })
    for (const [text, how] of [[t.replaceAll, 'replace'], [t.skipAll, 'skip']]) {
      actions.append(Object.assign(document.createElement('button'), { type: 'button', textContent: text, onclick: answered(how) }))
    }
    li.append(actions)
    $('conflict-list').replaceChildren(li)
    $('conflicts-done').hidden = false
    $('conflicts-done').parentElement.hidden = false
    $('conflicts-done').dataset.choice = 'skip'
    $('conflicts-done').textContent = t.skipAll
    $('conflicts-done').onclick = answered('skip')
    $('conflicts').hidden = false
  })
}

async function uploadFiles(place = { chat: state.ctx.chat.id, ...(state.folder ? { folder: state.folder } : {}) }) {
  hideBanner()
  // One upload at a time: the button is back once the files are in the list and anything to ask is asked.
  state.uploading = true
  try {
    const before = new Set(state.entries.map((e) => e.id))
    // The host's file picker, into the folder on screen; [] when the person cancels.
    const arrived = await gugu.files.upload(place)
    // What arrived is in the list, to open like any other file (the picker took the gesture's time).
    await refreshList()
    return askAboutNames(arrived, before)
  } catch (error) {
    // A partial failure rejects too, after the rest are stored: the list shows what arrived.
    await refreshList()
    showBanner(error.code === 'too-large' ? fmt(state.t.uploadTooLarge, { e: error.message }) : failureText(error), 'error', false, error)
  } finally {
    state.uploading = false
  }
}

// A name that was already there (子文件夹): the folder kept both — the database gave the new one 「 (n)」. The host says
// which file it clashed with (`clashWith`): this page never guesses from a name (a file picked as 「photo (2).jpg」 is just
// that; an NFD name from macOS is the same name). Asked once the files are in: keep both, or put the new content in the
// old file (its new content; a text file cannot be replaced, so its new copy can only be dropped).
function askAboutNames(arrived, before) {
  const t = state.t
  const clashes = []
  for (const entry of arrived) {
    const old = entry.clashWith ? state.entries.find((e) => e.id === entry.clashWith && before.has(e.id)) : null
    if (old && !isFolder(old)) clashes.push({ entry, old })
  }
  if (clashes.length === 0) return Promise.resolve(arrived)
  const kept = new Map(arrived.map((entry) => [entry.id, entry]))
  let finish
  const settled = new Promise((resolve) => { finish = () => { $('conflicts').hidden = true; delete $('conflicts-done').dataset.choice; resolve([...kept.values()]) } })
  // One clash has only its two explicit choices. With several, keeping the rest is a named choice, never "OK".
  const remainingChoice = () => {
    $('conflicts-done').hidden = $('conflict-list').children.length < 2
    $('conflicts-done').parentElement.hidden = $('conflicts-done').hidden
    $('conflicts-done').dataset.choice = 'keep-remaining'
    $('conflicts-done').textContent = t.keepRemainingBoth
  }
  $('conflicts-done').onclick = () => { if ($('conflict-list').children.length > 1) finish() }
  $('conflict-list').replaceChildren(...clashes.map(({ entry, old }) => {
    const li = document.createElement('li')
    li.className = 'conflict'
    li.append(Object.assign(document.createElement('span'), { textContent: fmt(t.alreadyThere, { name: old.name, new: entry.name }) }))
    const actions = document.createElement('div')
    actions.className = 'conflict-actions'
    const act = (text, run) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = text
      button.onclick = async () => {
        for (const b of $('conflicts').querySelectorAll('button')) b.disabled = true
        try {
          kept.set(entry.id, await run())
          li.remove()
          if (!$('conflict-list').children.length) finish()
          else remainingChoice()
        } catch (error) {
          showBanner(failureText(error), 'error', false, error)
        }
        await refreshList()
        for (const b of $('conflicts').querySelectorAll('button')) b.disabled = false
      }
      return button
    }
    actions.append(act(t.keepBoth, async () => entry))
    if (entry.type === 'binary' && old.type === 'binary') {
      actions.append(act(t.replaceOld, async () => {
        const file = await gugu.files.open(entry, { readOnly: true })
        const blob = await file.blob()
        file.close()
        await gugu.files.replace(old, blob, { expectedUpdatedAt: old.updatedAt })
        await gugu.files.remove(entry)
        return { ...old, contentType: entry.contentType }
      }))
    } else {
      actions.append(act(t.dropNew, async () => { await gugu.files.remove(entry); return old }))
    }
    li.append(actions)
    return li
  }))
  remainingChoice()
  $('conflicts').hidden = false
  return settled
}

async function removeFile(entry) {
  hideBanner()
  try {
    if (state.current?.entry.id === entry.id) closeCurrent()
    await gugu.files.remove(entry)
    if (inWorkspace()) readAgain(entry)
  } catch (error) {
    showBanner(failureText(error), 'error', false, error)
  }
  await refreshList()
}

// ─── the open file ──────────────────────────────────────────────────────────

function closeCurrent() {
  const current = state.current
  if (!current) return
  state.current = null
  syncBlockControls()
  for (const off of current.offs) off()
  current.unbind?.()
  current.view?.destroy()
  current.stopWatching?.()
  current.file?.close()
  clearShownFile()
}

function clearShownFile() {
  syncBlockControls()
  $('editor').replaceChildren()
  $('preview-doc').replaceChildren()
  $('peers').replaceChildren()
  $('doc-empty').hidden = $('preview-cut').hidden = true
  document.body.classList.remove('empty-doc')
  hideBlockHandle()
  showSelection([], null)
  state.found = null
  applyMarks()
  hideBanner()
}

/** A file this App edits as a live document: wherever it can be one, as `files.open` says. Other names are edited whole. */
const isLiveName = (name) => /\.(md|markdown|json)$/i.test(name)
const isMarkdownName = (name) => /\.(md|markdown)$/i.test(name)
const LONG_TEXT = 256 * 1024
const PARKED_CLEAN_FILES = 16

/** The file the host handed this page (ctx.file): every file opens through the host (真源 §2.6). */
async function openHanded(maxBytes) {
  stopRetry()
  state.notNow = null
  const handed = state.ctx.file
  const token = { id: handed.id }
  state.opening = token
  // A place is the file's its link names (#7257): another file opening drops it.
  if (state.place && state.place.file !== token.id) state.place = null
  leaveCurrent()
  document.body.classList.add('show-doc')
  try {
    // Left and come back to: as it was, edits and undo history.
    const parked = state.parked.get(handed.id)
    if (parked) {
      state.parked.delete(handed.id)
      moveToTab(parked, state.ctx.tabId)
      if (parked.source) await showWhole(parked)
      else {
        state.current = parked
        applyMode()
        showDoc(parked.entry)
        document.body.dataset.kind = 'json'
        $('editor').append(parked.view.dom)
        showDirty(parked, parked.saidDirty)
      }
      return
    }
    // What an editor left unsaved is in its draft, which a live document never reads: such a file opens whole until it is saved or discarded.
    if (handed.workspace && (!isLiveName(handed.id) || (await gugu.files.draft(handed).catch(() => null)) !== null)) {
      await openWhole(handed, token, maxBytes)
      return
    }
    const file = await gugu.files.open(handed)
    if (state.opening !== token) {
      file.close()
      return
    }
    if (file.type === 'binary' || file.readOnlyReason === 'stored-bytes') {
      // Text that cannot be a live document is edited whole; a chat's stored text comes with what it holds.
      const first = file.readOnlyReason === 'stored-bytes' ? { content: file.text, exact: file.exact } : null
      const { entry } = file
      file.close()
      if (first || entry.workspace) await openWhole(entry, token, maxBytes, first)
      else showDownloadOnly(entry)
      return
    }
    // A text file is edited in place, every keystroke shared as it is typed; a JSON object's changes wait for Apply.
    const current = { entry: file.entry, file, view: null, unbind: null, offs: [], liveText: file.type === 'text' }
    state.current = current
    // Its pencil is this file's: to edit it, to copy a read-only one, or none (`applyMode`).
    applyMode()
    showDoc(file.entry)
    watchStatus(current)
    watchPresence(current)
    if (file.type !== 'text') mountJson(current)
    else if (isMarkdownName(file.entry.name)) await mountText(current, previewReady)
    else await mountPlain(current)
  } catch (error) {
    if (state.opening !== token) return
    showDocMessage(error.code === 'denied' ? state.t.denied : failureText(error))
    if (error.code !== 'denied' && !noLiveDocuments(error)) offerRetry(handed, maxBytes)
    if (notNowFailure(error)) state.notNow = handed.id
  } finally {
    if (state.opening === token) state.opening = null
  }
}

/** Draw the page (index.html starts it `reading`): what it shows is ready. */
function reveal() {
  document.body.classList.remove('reading')
}

// A file that could not be opened (its machine out of reach, say): a way to try again, and again by itself when its machine is back.
function offerRetry(handed, maxBytes) {
  const again = () => {
    stopRetry()
    void openHanded(maxBytes)
  }
  const retry = Object.assign(document.createElement('button'), { type: 'button', textContent: state.t.retry, onclick: again })
  $('doc-message').append(document.createElement('br'), retry)
  state.retryWatch = handed.workspace ? gugu.files.onChanged({ workspace: handed.workspace, id: handed.id }, (change) => { if (change.kind === 'resync') again() }) : null
}

function stopRetry() {
  state.retryWatch?.()
  state.retryWatch = null
}

// The host handed it to this App (it claims the name), so nobody else says why: this page does (复核 10-15).
function showDownloadOnly(entry) {
  showDocMessage(state.t.downloadOnly)
  document.body.classList.add('binary', 'show-doc')
  $('doc-title').textContent = entry.name
  showEntry(entry)
  void showDocPath(entry)
}

/**
 * A file edited whole as this page's views read a file — `text`, `onChange`, `anchor` / `resolve` — on the editor's own
 * document, and `bind`, which a live file's `gugu.bind.codemirror` stands for. Left with unsaved edits it keeps the editor's
 * state, and takes the file's changes there.
 */
function bufferFile(cm, entry, initial, readOnly, source) {
  const anchors = bufferAnchors()
  const listeners = new Set()
  const { Transaction, StateEffect } = cm.state
  const outsideHistory = Transaction.addToHistory.of(false)
  let view = null
  let parked = cm.EditorState.create({ doc: initial })
  let hasBound = false
  const docText = () => (view?.state ?? parked).doc.toString()
  const changed = () => { for (const listener of listeners) listener({}) }
  // The source owns the buffer from its first read, before either view has finished loading.
  source.attach({
    text: docText,
    apply(hunks) {
      const changes = hunks.map(({ from, to, insert }) => ({ from, to, insert }))
      if (view) view.dispatch({ changes, annotations: outsideHistory })
      else {
        const update = parked.update({ changes, annotations: outsideHistory })
        parked = update.state
        anchors.moved(update.changes)
        changed()
      }
    },
  })
  return {
    type: isMarkdownName(entry.name) ? 'text' : 'source',
    readOnly,
    get text() { return docText() },
    anchor: anchors.anchor,
    resolve: anchors.resolve,
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: () => source.close(),
    park() {
      parked = view.state
      view = null
    },
    bind(editor) {
      view = editor
      const buffer = parked
      parked = null
      if (hasBound) {
        view.setState(buffer)
        return () => undefined
      }
      hasBound = true
      view.dispatch({ changes: { from: 0, insert: buffer.doc }, annotations: outsideHistory })
      view.dispatch({ effects: StateEffect.appendConfig.of([
        cm.EditorState.readOnly.of(readOnly),
        cm.EditorView.editable.of(!readOnly),
        cm.EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          anchors.moved(update.changes)
          source.edited()
          changed()
        }),
      ]) })
      return () => undefined
    },
  }
}

const noteDraftFailure = (error) => void gugu.reportError(`Unsaved edits were not kept for after a crash: ${error.message}`, { level: 'hint' })

/** A chat's file goes back as its new content, `files.replace`; a working copy's as itself, wherever it is. */
function wholeFileCalls(current) {
  const ref = () => current.entry
  if (current.entry.workspace) {
    return {
      read: (maxBytes) => gugu.files.readText(ref(), { maxBytes }),
      write: (text) => gugu.files.writeText(ref(), text),
      // A draft not kept is not a save that failed (its machine may be off): the App's record says so, the page does not.
      draft: {
        get: () => gugu.files.draftWithBase(ref()),
        put: (text, base) => gugu.files.draft(ref(), text, { base }),
        clear: () => gugu.files.draft(ref(), null),
        failed: noteDraftFailure,
      },
    }
  }
  return {
    async read() {
      const file = await gugu.files.open(ref())
      try {
        if (file.readOnlyReason !== 'stored-bytes') return { becameDocument: true }
        current.entry = file.entry
        return { content: file.text }
      } finally {
        file.close()
      }
    },
    async write(text) {
      current.entry = await gugu.files.replace(ref(), new Blob([text], { type: ref().contentType }), { expectedUpdatedAt: ref().updatedAt })
    },
  }
}

async function openWhole(entry, token, maxBytes, first = null) {
  const cm = await editorKit()
  // The host hands a page a file's place; what it is comes with its first read.
  if (entry.workspace && !first) {
    const name = entry.id.split(/[\\/]/).pop()
    // A file that takes a while says how far it has come; another machine's over a slow link can take minutes.
    const onProgress = (done, total) => {
      if (state.opening === token && total > LONG_TEXT) showDocMessage(fmt(state.t.openingProgress, { name, done: sizeOf(done), total: sizeOf(total) }))
    }
    first = await gugu.files.readText(entry, { maxBytes, onProgress })
    entry = first.entry
  }
  const current = { entry, view: null, unbind: null, offs: [], tabId: state.ctx.tabId }
  const source = sourceFile({
    io: wholeFileCalls(current),
    text: cm,
    onChange: () => showSourceState(current),
    // Saved as what a document is (comments taken out of a JSON file, say): from here on it opens live.
    onDocument: () => { if (state.current === current) void openHanded() },
    onError: (error) => {
      current.saveFailedShown = true
      // A machine too old stays too old when it reconnects: only one out of reach is worth trying again.
      current.saveOwed = error.code === 'unavailable'
      showBanner(error.code === 'content-changed' ? fmt(state.t.saveHeld, { name: current.entry.name }) : fmt(state.t.saveFailed, { name: current.entry.name, e: machineSays(error) ?? error.message }), 'error')
    },
  })
  const loaded = await source.load(maxBytes, first)
  if (state.opening !== token) return
  if (loaded.kind === 'binary') return showDownloadOnly(entry)
  if (loaded.kind === 'too-large') return showTooLarge(entry, loaded.totalSize)
  current.source = source
  // A read-only file (a message's attachment, one made so) is read, never written back: its way to change is a copy.
  const readOnly = first?.exact === false || !canWriteHere(entry) || entry.readOnly
  current.file = bufferFile(cm, entry, loaded.initial, readOnly, source)
  current.readOnlyNote = first?.exact === false
  current.jsonApply = () => saveWhole(current)
  current.jsonDiscard = () => source.discard()
  current.stopWatching = gugu.files.onChanged(entry.workspace ? { workspace: entry.workspace, id: entry.id } : { chat: entry.chat }, (change) => {
    const here = change.kind === 'resync' || change.gone?.includes(entry.id) || (change.changes ?? change.entries ?? []).some((c) => (c.id ?? c.path) === entry.id)
    if (!here) return
    // Its machine is back: the save it could not take is taken now, so "cannot be reached" does not outlive the outage.
    void (change.kind === 'resync' && current.saveOwed && state.current === current ? source.retrySave() : source.refresh())
  }, entry.workspace ? { onReady: () => source.refresh() } : undefined)
  await showWhole(current)
}

async function showWhole(current) {
  const { file, entry } = current
  state.current = current
  applyMode()
  showDoc(current.entry)
  if (file.readOnly) {
    $('doc-status').textContent = state.t.readOnly
    if (current.readOnlyNote) showBanner(state.t.notUtf8ReadOnly, 'info', true)
  }
  if (file.type === 'text') await mountText(current, previewReady)
  else {
    document.body.dataset.kind = 'json'
    const cm = await editorKit()
    if (state.current !== current) return
    const languageId = cm.code.languageFor(entry.name)
    const language = await cm.code.load(languageId).catch((error) => {
      void gugu.reportError(`Syntax highlighting of ${languageId} did not load: ${error.message}`)
      return []
    })
    if (state.current !== current) return
    current.view = new cm.EditorView({
      parent: $('editor'),
      extensions: [
        cm.EditorView.editorAttributes.of({ class: 'code-view' }),
        cm.view.highlightActiveLine(),
        lineNumberSelection(cm),
        cm.commands.history(),
        cm.keymap.of(cm.commands.historyKeymap),
        cm.code.editing({ language, dark: state.ctx.themeMode === 'dark', editable: !file.readOnly, phrases: state.t.codePhrases }),
        selectionWatch(cm),
      ],
    })
    current.unbind = file.bind(current.view)
    current.view.focus()
  }
  showSourceState(current)
}

function showTooLarge(entry, size) {
  if (size > HARD_MAX_BYTES) {
    showDocMessage(fmt(state.t.overHardMax, { size: sizeOf(size) }))
    showEntry(entry)
    return
  }
  showDocMessage(fmt(state.t.tooLarge, { size: sizeOf(size) }))
  showEntry(entry)
  const open = document.createElement('button')
  open.type = 'button'
  open.textContent = state.t.openAnyway
  open.onclick = () => {
    showDocMessage(fmt(state.t.openingLong, { name: entry.name, size: sizeOf(size) }))
    showEntry(entry)
    void openHanded(HARD_MAX_BYTES)
  }
  $('doc-message').append(document.createElement('br'), open)
}

function saveWhole(current) {
  return current.source.save()
}

/** The file shown in another tab now: its edits, and their dot, go with it. */
function moveToTab(current, tabId) {
  if (current.tabId === tabId) return
  if (current.saidDirty) void gugu.setTabDirty?.(current.tabId, false)
  current.tabId = tabId
  if (current.saidDirty) reportDirty(current)
}

function reportDirty(current) {
  if (current.tabId) void gugu.setTabDirty?.(current.tabId, current.saidDirty)
}

function showDirty(current, dirty) {
  if (dirty !== current.saidDirty) {
    current.saidDirty = dirty
    reportDirty(current)
  }
  if (state.current !== current) return
  document.body.classList.toggle('json-dirty', dirty)
  if (state.picks.length) requestAnimationFrame(placeSelection)
  showSyncWord()
}

function showSourceState(current) {
  const { source } = current
  showDirty(current, source.dirty)
  if (state.current !== current) return
  const note = source.deleted ? state.t.deletedHere : source.tooLarge !== null ? fmt(state.t.grewTooLarge, { size: sizeOf(source.tooLarge) }) : null
  // A failed save's words stay until a save goes through.
  if (current.saveFailedShown && !source.dirty) {
    current.saveFailedShown = false
    hideBanner()
  }
  if (note) showBanner(note, 'info', true)
  else if (current.noteShown) hideBanner()
  current.noteShown = !!note
}

function folderAddItems() {
  return inWorkspace() ? makeHereItems()
    : [[state.t.newDoc, () => startCreate('document')], [state.t.newFolder, createFolder], { text: state.t.upload, disabled: state.uploading, run: () => uploadFiles() },
      { separator: true }, { text: state.t.folderRules, run: () => showRulesDialog() }]
}

function showPhoneGroupFolderMenu() {
  if (!phoneGroupFolderMenu() || !canRead() || state.picked.size || state.selecting) return
  const toolbar = $('place-switch').parentElement
  const { right, top } = toolbar.getBoundingClientRect()
  toggleMenu(toolbar, [
    { text: state.t.searchMenu, run: () => showSearch(true) },
    { text: state.t.sort, children: folderSortItems() },
    ...(canAddHere() ? [{ text: state.t.createMenu, children: folderAddItems() }] : []),
  ], { point: { x: right - 8, y: top + 4 } })
}

/** The host's question about a tab, answered by saying again whether it holds anything unsaved (extension-tab-provider). */
async function answerAboutTab(commandId) {
  const [, action, tabId] = /^gugu\.file\.(save|discard):(.+)$/.exec(commandId) ?? []
  if (!action) return
  const current = [state.current, ...state.parked.values()].find((one) => one?.jsonApply && one.tabId === tabId)
  if (!current) {
    void gugu.setTabDirty?.(tabId, false)
    return
  }
  // A parked file's editor state takes the same calls as a shown one.
  if (action === 'save') await current.jsonApply()
  else current.jsonDiscard()
  // A rejected edit (for example invalid JSON) must also answer the outstanding close request.
  if (current.saidDirty) reportDirty(current)
  else if (state.parked.get(current.entry.id) === current) letGoOfParked(current)
}

/**
 * A file edited whole stays with this page while another is shown (one page serves a pane's file tabs): its edits and its
 * undo history, as the host's editor kept them while the tab was open. The page is not told when a clean tab closes, so the
 * clean ones are a bounded few, the oldest going first; what is unsaved always stays.
 */
function leaveCurrent() {
  const current = state.current
  // A live JSON object still has an unapplied editor buffer. Keep it until Apply or Discard.
  if (current?.saidDirty && !current.source) {
    state.current = null
    state.parked.set(current.entry.id, current)
    clearShownFile()
    return
  }
  if (!current?.source || !current.view) {
    closeCurrent()
    return
  }
  state.current = null
  for (const off of current.offs) off()
  current.offs = []
  current.file.park()
  current.unbind = null
  current.view.destroy()
  current.view = null
  state.parked.set(current.entry.id, current)
  clearShownFile()
  const clean = [...state.parked.values()].filter((one) => !one.saidDirty)
  for (const one of clean.slice(0, Math.max(0, clean.length - PARKED_CLEAN_FILES))) letGoOfParked(one)
}

function letGoOfParked(current) {
  state.parked.delete(current.entry.id)
  for (const off of current.offs) off()
  current.view?.destroy()
  current.stopWatching?.()
  current.file.close()
}

async function mountText(current, preview) {
  const prepared = await preview
  if ('error' in prepared) throw prepared.error
  const { md } = prepared
  if (state.current !== current) return
  const { file } = current
  document.body.dataset.kind = 'text'
  // Others' words (`chat`): raw HTML stays text, nothing loads; a relative link opens the file beside this one. Each
  // block says its lines (`sourceLines`): a selection there is cited by them, a pill's lines are found there.
  // A file this long (its bytes, as every door measures a file) takes the page many seconds to draw and more memory than a
  // phone has: it opens in its source, and its preview, drawn when asked for, is of its start.
  const longFile = () => current.entry.size > LONG_TEXT
  const render = () => {
    if (state.current !== current) return
    md.render($('preview-doc'), longFile() ? firstBytes(file.text, LONG_TEXT) : file.text, { density: 'comfortable', frontmatter: true, sourceLines: true, file: current.entry })
    $('preview-cut').hidden = !longFile()
    current.previewPending = current.previewDeferred = false
    syncBlockControls()
    previewMarks()
    // A task is ticked where it is read (its line's [ ] / [x], below); not in a file this person may only read.
    for (const box of $('preview').querySelectorAll('li > input[type=checkbox], li > p:first-child > input[type=checkbox]')) box.disabled = !!file.readOnly
    const empty = !file.text.trim()
    document.body.classList.toggle('empty-doc', empty)
    $('doc-empty').hidden = !empty
    $('doc-empty-hint').hidden = $('empty-write').hidden = $('empty-draft').hidden = !!file.readOnly
  }
  const noPreviewYet = () => document.body.dataset.mode === 'edit' && longFile()
  const changed = debounce(() => { if (noPreviewYet()) current.previewDeferred = true; else render() }, 120)
  current.offs.push(file.onChange((event) => { if (!event.entry) { current.previewPending = true; hideBlockHandle(); changed() } }))
  current.drawPreview = render
  if (longFile()) setMode('edit')
  if (noPreviewYet()) current.previewPending = current.previewDeferred = true
  else render()
  // Reading does not wait for the source editor's module and construction.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const cm = await editorKit()
  if (state.current !== current) return
  current.marks ??= lineMarks(cm)
  current.view = new cm.EditorView({
    parent: $('editor'),
    extensions: [cm.basicSetup, markdownSupport(cm), cm.EditorView.lineWrapping, editorTheme(cm), selectionWatch(cm), current.marks.extension, blockCompletions(current, cm)],
  })
  current.unbind = file.bind ? file.bind(current.view) : gugu.bind.codemirror(current.view, file)
  syncBlockControls()
  showPlace()
}

// A live text file that is not markdown (a chat's .txt): its text alone, as the code view shows a file, with no preview.
async function mountPlain(current) {
  document.body.dataset.kind = 'json'
  const cm = await editorKit()
  if (state.current !== current) return
  current.marks ??= lineMarks(cm)
  current.view = new cm.EditorView({
    parent: $('editor'),
    extensions: [cm.basicSetup, cm.EditorView.lineWrapping, editorTheme(cm, false), selectionWatch(cm), current.marks.extension],
  })
  current.unbind = current.file.bind ? current.file.bind(current.view) : gugu.bind.codemirror(current.view, current.file)
  showPlace()
}

// The selected text — in the editor (the source, each range of a multiple selection) or the preview — kept as it
// changes, with the lines it was written on and where it is on screen. One bar is drawn over it, by the runtime, in the
// same frame as the page scrolls: over words being read, the host's selection menu (`gugu.files.showSelection`, API 60 —
// Copy, Cite, Comment, as the file's table says); over words being edited, only the marks they can be wrapped in
// (`gugu.files.showSelectionBar`, API 83). While editing, Cite and Comment are the file menu's (a right click).
let selectionEnd = null // () => the selection's end on screen, read again as the page scrolls
let selectionStart = null
let picksInPreview = false
let picksFromSearch = false // the find box picked them: kept for a right click, no menu pops over them

function showSelection(picks, end, inPreview = false, start = end, fromSearch = false) {
  state.picks = picks
  picksFromSearch = fromSearch
  selectionEnd = picks.length ? end : null
  selectionStart = picks.length ? start : null
  picksInPreview = inPreview && picks.length > 0
  document.body.classList.toggle('has-selection', picks.length > 0)
  document.body.classList.toggle('picks-in-preview', picksInPreview)
  // After the editor's update and the page's layout: reading positions inside an update is not allowed.
  requestAnimationFrame(placeSelection)
}

const FORMATS = [['bold', 'bold'], ['italic', 'italic'], ['code', 'braces'], ['link', 'link']]

function placeSelection() {
  const at = selectionEnd?.(), from = selectionStart?.()
  const shown = !picksFromSearch && at && from && (at.top || at.bottom) ? { at, from } : null // a pane that is not shown has no place on screen
  const view = state.current?.view
  const editing = !!shown && !picksInPreview && !!view && !view.state.readOnly && document.body.dataset.kind !== 'json'
    && document.body.dataset.state === 'doc'
  showToHost(editing ? null : shown)
  if (!gugu.files.showSelectionBar) return
  gugu.files.showSelectionBar(editing ? {
    // A finger's layout: docked at the bottom, where a thumb reaches and the keyboard does not cover the words.
    rect: touchPane?.matches ? null : boxOf(shown),
    items: FORMATS.map(([id, icon]) => ({ id, icon, title: state.t[id] })),
    onPress: format,
  } : null)
}

const boxOf = ({ at, from }) => ({ x: from.left, y: from.top, width: Math.max(0, (at.right ?? at.left) - from.left), height: Math.max(0, at.bottom - from.top) })

// The selection as the host's menu takes it: the file, the words (a code file's as its lines are), the source lines of
// each range and their box.
function showToHost(shown) {
  if (!gugu.files.showSelection) return
  const current = state.current
  const picked = shown && current ? state.picks.filter((pick) => pick.lines && pick.text) : []
  const header = $('doc-selection')
  header.toggleAttribute('data-file-selection-header', !!touchPane?.matches)
  const located = !document.body.classList.contains('json-dirty') && !current?.view?.composing && picked.length === state.picks.length
  gugu.files.showSelection(shown && current && state.picks.length ? {
    file: current.entry,
    text: state.picks.map((pick) => pick.text).join('\n'),
    // Each range its place, as a pill's link writes lines; the host names them (「第 3–4 行」).
    places: (located ? picked : []).map(({ lines: [first, last] }) => ({ at: { lines: first === last ? `${first}` : `${first}-${last}` } })),
    ...(current.file.type === 'text' ? {} : { code: true }),
    rect: boxOf(shown),
  } : null)
}

function selectionWatch(cm) {
  return cm.EditorView.updateListener.of((update) => {
    if (update.view.hasFocus && (update.focusChanged || update.selectionSet || update.docChanged)) showBlockHandle({ editorView: update.view })
    if (!update.selectionSet && !update.docChanged) return
    const { doc, selection } = update.state
    const { view } = update
    // A range that ends at the start of a line does not take that line.
    const picks = selection.ranges.filter((range) => !range.empty).map(({ from, to }) => ({
      text: doc.sliceString(from, to),
      lines: [doc.lineAt(from).number, doc.lineAt(doc.lineAt(to).from === to ? to - 1 : to).number],
    }))
    showSelection(picks, () => (view.dom.isConnected ? view.coordsAtPos(selection.main.head) : null), false,
      () => (view.dom.isConnected ? view.coordsAtPos(selection.main.from) : null),
      // A replacement that moves no selection leaves it the find box's.
      pickedBySearch(update) || (!update.selectionSet && picksFromSearch))
  })
}

// A match the find box jumped to, or the next one after a replacement. ⌘D and ⇧⌘L typed in the text are the person's own.
function pickedBySearch(update) {
  return update.transactions.some((tr) => tr.isUserEvent('input.replace')
    || (tr.isUserEvent('select.search') && !(tr.isUserEvent('select.search.matches') && update.view.hasFocus)))
}

bindPreviewMathCopy($('preview-doc'))
// The preview's selection is the page's own; its lines are the source lines its ends fall on (`previewSelectionLines`),
// its words a formula's TeX once (`previewSelectionText`).
document.addEventListener('selectionchange', () => {
  const picked = document.getSelection()
  if (picked && !picked.isCollapsed && $('preview').contains(picked.anchorNode) && $('preview').contains(picked.focusNode)) {
    const range = picked.getRangeAt(picked.rangeCount - 1)
    const pick = { text: previewSelectionText(range), lines: previewSelectionLines(range) }
    showSelection([pick], () => (range.endContainer.isConnected ? ([...range.getClientRects()].at(-1) ?? range.getBoundingClientRect()) : null), true, () => range.startContainer.isConnected ? range.getClientRects()[0] ?? range.getBoundingClientRect() : null)
  } else if (picksInPreview) {
    showSelection([], null)
  }
})
document.addEventListener('scroll', placeSelection, true)
for (const type of ['compositionstart', 'compositionend']) document.addEventListener(type, () => {
  if (state.picks.length) requestAnimationFrame(placeSelection)
})

// A place as the pill a cite makes (#7238): its lines (`at`: `{ lines, h }` — h finds them again once the file changes),
// named by them; the file's name before them is gugu's. A preview block without lines names none: it points at the file.
function refOf(current, { lines }) {
  if (!lines) return { file: current.entry }
  const [first, last] = lines
  return { file: current.entry, at: placeOf(current.file.text, first, last), label: fmt(first === last ? state.t.line : state.t.lines, { first, last }) }
}

// Cite (a block's ⋯ menu; a right click is the host's file menu): the places, each a pill into this chat's composer (a gugu.dispatch draft with refs) — its link names
// the lines, so the words picked are not quoted beside it; the person says what to do with them, @s whom they like and
// sends it; a code file's the same. A JSON file's view is not its text: its cite stays as it was, each range quoted with
// the lines it is shown on, and a pill to the file. Called inside the click, as a draft needs.
async function cite(current, picks) {
  const cited = citeOf(current, picks)
  if (!cited) return
  try {
    await gugu.dispatch(cited.text, { draft: true, refs: cited.refs })
    // Words picked go with the selection; a block cited from its menu had none on screen to drop.
    if (picks.some((pick) => pick.text)) dropSelection()
  } catch (error) {
    showBanner(failureText(error), 'error', false, error)
  }
}

// Cited, the words are on their way: the selection goes, as after a copy into somewhere else.
function dropSelection() {
  document.getSelection()?.removeAllRanges()
  showSelection([], null)
}

// What a cite carries: a pill per place.
function citeOf(current, picks) {
  if (!current || !picks.length) return null
  const quoted = ({ text, lines: [first, last] }) =>
    `${fmt(first === last ? state.t.line : state.t.lines, { first, last })}\n${text.replace(/\s+$/, '').split('\n').map((line) => `> ${line}`).join('\n')}`
  if (current.file.type === 'text' || current.file.type === 'source') return { text: '', refs: picks.map((pick) => refOf(current, pick)) }
  return { text: picks.map(quoted).join('\n\n'), refs: [{ file: current.entry }] }
}

// Lines marked in the source — the place a pill pointed at — as line decorations that follow edits;
// a link's found words (`{ from, to, cls }`) as a mark on just them.
function lineMarks(cm) {
  const { StateEffect, StateField } = cm.state
  const { Decoration } = cm.view
  const set = StateEffect.define()
  const decorate = (doc, spans) => Decoration.set(spans.flatMap((span) => {
    if (!Array.isArray(span)) return span.to <= doc.length ? [Decoration.mark({ class: span.cls }).range(span.from, span.to)] : []
    const [first, last, cls] = span
    const lines = []
    for (let n = first; n <= Math.min(last, doc.lines); n += 1) lines.push(Decoration.line({ class: cls }).range(doc.line(n).from))
    return lines
  }), true)
  const field = StateField.define({
    create: () => Decoration.none,
    update(marks, tr) {
      let next = marks.map(tr.changes)
      for (const effect of tr.effects) if (effect.is(set)) next = decorate(tr.state.doc, effect.value)
      return next
    },
    provide: (f) => cm.EditorView.decorations.from(f),
  })
  return { extension: field, set }
}

function applyMarks() {
  const current = state.current
  const spans = state.found?.lines ? [[...state.found.lines, 'cm-found']] : []
  if (state.found?.text) spans.push({ ...state.found.text, cls: 'cm-found-text' })
  if (current?.view && current.marks) current.view.dispatch({ effects: current.marks.set.of(spans) })
  previewMarks()
}

/** The preview's blocks written on lines of `span` — the innermost (a list item, not its list as well). */
function blocksOn(span) {
  const over = (b) => { const s = spanOf(b.dataset.line); return s && span && s[0] <= span[1] && span[0] <= s[1] }
  const hits = [...$('preview').querySelectorAll('[data-line]')].filter(over)
  return hits.filter((b) => !hits.some((o) => o !== b && b.contains(o)))
}

function previewMarks() {
  const found = new Set(blocksOn(state.found?.lines))
  for (const block of $('preview').querySelectorAll('[data-line]')) {
    block.classList.toggle('md-found', found.has(block))
  }
  foundWords([...found])
}

// A link's found words within the preview's block, where the page can mark text without changing it (CSS Custom Highlight).
function foundWords(blocks) {
  if (!globalThis.CSS?.highlights) return
  CSS.highlights.delete('found')
  const words = state.found?.words
  for (const block of words ? blocks : []) {
    const range = textRange(block, words) ?? textRange(block, plainWords(words))
    if (range) return void CSS.highlights.set('found', new globalThis.Highlight(range))
  }
}

/** Where `words` first stand in `root`'s text, by the source's rule (`findIn`), as a range over its text nodes. */
function textRange(root, words) {
  const nodes = []
  let all = ''
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    nodes.push([node, all.length])
    all += node.data
  }
  const hit = findIn(all, words)
  if (!hit) return null
  const point = (offset) => { const [node, start] = nodes.findLast(([, s]) => s <= offset); return [node, offset - start] }
  const range = document.createRange()
  range.setStart(...point(hit.from))
  range.setEnd(...point(hit.to))
  return range
}

// A pill opened this file (#7238: the `link` event a gugu link brings, `query` the pill's `at`): its lines, found again if
// the file has changed since (`relocate`), scrolled to and marked in the source and the preview until the next press. A
// link's `find=` names words instead (or within its lines): their first place, the words themselves marked too.
// Held until that file's text is drawn: the link names its file (#7257: `link.file`).
function goTo(link) {
  state.place = { query: link.query, file: link.file }
  showPlace()
}

function showPlace() {
  const current = state.current
  if (!state.place || !current?.view || state.place.file !== current.entry.id) return
  const { lines, h, n, find } = state.place.query
  state.place = null
  const span = spanOf(lines)
  // A JSON file's view has no lines of its text.
  if ((!span && !find) || current.file.type !== 'text') return
  const { doc } = current.view.state
  const kept = span && (h ? relocate(current.file.text, span, h, Number(n ?? 1)) : { first: span[0], last: span[1], moved: false })
  const hit = find ? findIn(current.file.text, find, kept ? [kept.first, kept.last] : span) : null
  const found = hit ? { first: hit.lines[0], last: hit.lines[1], moved: false } : find ? null : kept
  if (state.found?.said) hideBanner()
  const gone = () => showBanner(find ? fmt(state.t.findGone, { words: find }) : state.t.placeGone, 'info', true)
  if (!found && !span) {
    state.found = { lines: null, said: true }
    applyMarks()
    return gone()
  }
  const at = found ? [found.first, found.last] : span.map((n) => Math.min(n, doc.lines))
  state.found = { lines: found ? at : null, said: !found || found.moved, ...(hit ? { text: { from: hit.from, to: hit.to }, words: find } : {}) }
  applyMarks()
  current.view.dispatch({ effects: state.cm.EditorView.scrollIntoView(hit ? hit.from : doc.line(at[0]).from, { y: 'center' }) })
  blocksOn(at)[0]?.scrollIntoView?.({ block: 'center' })
  // Said until the next press on the file, as the mark stays (the file's status coming in does not take it away).
  if (found?.moved) showBanner(fmt(state.t.placeMoved, { lines: fmt(at[0] === at[1] ? state.t.line : state.t.lines, { first: at[0], last: at[1] }) }), 'info', true)
  else if (!found) gone()
}

// ─── the source's marks and the reading page's blocks (owner 10-30, folder-docs) ───────────────────────────────────

// Wraps each range of the source's selection in a mark — **bold**, *italic*, `code`, [link]() — or takes the mark away
// when it is already around it: one change to the same text everyone edits. A link leaves the caret in its ().
const MARKS = { bold: ['**', '**'], italic: ['*', '*'], code: ['`', '`'], link: ['[', ']()'] }

function format(kind) {
  const view = state.current?.view
  if (!view || picksInPreview || view.state.readOnly || !MARKS[kind]) return
  const [open, close] = MARKS[kind]
  const { EditorSelection } = state.cm.state
  const doc = view.state
  view.dispatch(doc.changeByRange((range) => {
    const wrapped = kind !== 'link' && doc.sliceDoc(range.from - open.length, range.from) === open && doc.sliceDoc(range.to, range.to + close.length) === close
    if (wrapped) {
      return {
        changes: [{ from: range.from - open.length, to: range.from }, { from: range.to, to: range.to + close.length }],
        range: EditorSelection.range(range.from - open.length, range.to - open.length),
      }
    }
    const end = range.to + open.length
    return {
      changes: [{ from: range.from, insert: open }, { from: range.to, insert: close }],
      range: kind === 'link' ? EditorSelection.cursor(end + 2) : EditorSelection.range(range.from + open.length, end),
    }
  }))
  view.focus()
}

// Editing a block: one control uses the existing source span. The bound editor owns writes and undo;
// the file's existing anchor follows that position while a picker is open or another person edits the document.
let handleBlock = null
let handleFrame = null
let handleTarget = null
let handleHideTimer = null
let blockMenuOpen = false
let blockControlsListening = false

function cancelBlockHandleHide() {
  clearTimeout(handleHideTimer)
  handleHideTimer = null
}

function scheduleBlockHandleHide() {
  cancelBlockHandleHide()
  handleHideTimer = setTimeout(hideBlockHandle, 150)
}

function scheduleBlockHandleHideUnlessHovered() {
  if (!$('preview').matches(':hover') && !blockControls.matches(':hover')) scheduleBlockHandleHide()
}

function hideBlockHandle(force = false) {
  if (force) {
    if (handleFrame !== null) cancelAnimationFrame(handleFrame)
    handleFrame = handleTarget = null
  }
  cancelBlockHandleHide()
  if (!force && blockControls.contains(document.activeElement)) return
  if (force || !blockMenuOpen) {
    if (blockControls.contains(document.activeElement)) $('preview').focus({ preventScroll: true })
    handleBlock = null
    blockControls.hidden = true
  }
}

function blockControlsEnabled() {
  const current = state.current
  return !!current?.view && current.file.type === 'text' && !current.file.readOnly && !current.view.state.readOnly
    && !current.previewPending && !touchPane?.matches && document.body.dataset.mode !== 'preview'
}

function syncBlockControls(reposition = false) {
  const enabled = blockControlsEnabled()
  const changed = enabled !== blockControlsListening
  if (changed) {
    blockControlsListening = enabled
    for (const id of ['preview', 'editor']) {
      const root = $(id)
      const bind = enabled ? root.addEventListener.bind(root) : root.removeEventListener.bind(root)
      bind('pointermove', showBlockHandle)
      bind('pointerenter', cancelBlockHandleHide)
      bind('pointerleave', scheduleBlockHandleHide)
    }
  }
  if (!enabled || changed || reposition) {
    hideBlockHandle(true)
    if (enabled && state.current.view.hasFocus) showBlockHandle({ editorView: state.current.view })
  }
}

function showBlockHandle(event) {
  if (!blockControlsEnabled()) return hideBlockHandle(true)
  cancelBlockHandleHide()
  // The handle sits inside the pane it serves: pointing at it keeps it where it is.
  if (blockControls.contains(event.target)) return
  handleTarget = { target: event.target, editorView: event.editorView }
  if (handleFrame === null) handleFrame = requestAnimationFrame(() => {
    try { placeBlockHandle() } catch (error) {
      hideBlockHandle(true)
      showBanner(failureText(error), 'error', false, error)
    }
  })
}

function placeBlockHandle() {
  handleFrame = null
  const target = handleTarget
  handleTarget = null
  if (!target || !blockControlsEnabled()) return hideBlockHandle(true)
  const current = state.current, view = current.view
  let element = target.target instanceof Element ? target.target : target.target?.parentElement
  let span, editor = target.editorView === view
  if (editor || $('editor').contains(element)) {
    editor = true
    const line = element?.closest('.cm-line')
    const position = line ? view.posAtDOM(line, 0) : view.state.selection.main.head
    // Use the editor's available tree; a decorative control must not force parsing on a keystroke.
    if (!state.cm.language.syntaxTreeAvailable(view.state, position)) return hideBlockHandle(true)
    let block = state.cm.language.syntaxTree(view.state).resolveInner(position, 1)
    while (block.parent?.parent) block = block.parent
    if (!block.parent || isFrontmatter(block)) return hideBlockHandle(true)
    span = [view.state.doc.lineAt(block.from).number, view.state.doc.lineAt(Math.max(block.from, block.to - 1)).number]
  } else {
    element = element?.closest('[data-line]')
    const root = $('preview-doc').firstElementChild
    if (!element || !root?.contains(element)) return
    while (element.parentElement !== root) element = element.parentElement
    span = spanOf(element.dataset.line)
    if (!previewBlock(view.state, state.cm, span)) return hideBlockHandle(true)
  }
  // One placement per frame; reading mode never registers this path.
  const first = editor ? view.coordsAtPos(view.state.doc.line(span[0]).from) : firstLine(element)
  if (!first) return hideBlockHandle(true)
  handleBlock = { span, element, editor }
  // The handle is placed in its block's own scroller, so scrolling carries it with the text in the same frame. It sits
  // where block editors put it (Notion, BlockNote, Tiptap): left of the text, centred on the block's first line. Where
  // the source shows line numbers it takes the place of that line's number, as an IDE draws a breakpoint, rather than
  // squeezing between the number and the text.
  const scroller = editor ? view.scrollDOM : $('preview')
  if (blockControls.parentElement !== scroller) scroller.append(blockControls)
  const origin = scroller.getBoundingClientRect()
  const numbers = editor ? view.dom.querySelector('.cm-lineNumbers') : null
  const column = numbers?.getClientRects().length ? numbers.getBoundingClientRect() : null
  const x = (left) => left - origin.left - scroller.clientLeft + scroller.scrollLeft
  blockControls.dataset.at = column ? 'number' : 'margin'
  blockControls.style.left = `${column ? x(column.left) : Math.max(28, x(first.left))}px`
  blockControls.style.width = column ? `${column.width}px` : ''
  blockControls.style.top = `${(first.top + first.bottom) / 2 - origin.top - scroller.clientTop + scroller.scrollTop}px`
  blockControls.hidden = false
}

// A rendered block's first line: the line box of its first visible text; a block without text (a picture, a diagram)
// is its own top, so the handle starts level with it.
function firstLine(element) {
  const box = element.getBoundingClientRect()
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.data.trim()) continue
    const range = document.createRange()
    range.selectNodeContents(text)
    const line = range.getClientRects()[0]
    if (line?.height) return { left: box.left, top: line.top, bottom: line.bottom }
  }
  return { left: box.left, top: box.top, bottom: box.top + blockHandle.offsetHeight }
}

// Opposite associations retain the first and last characters. A deleted block collapses the range, so the next
// paragraph cannot inherit its action. The current syntax tree still owns extents and neighbors at dispatch.
function blockRange(current, span) {
  const block = previewBlock(current.view.state, state.cm, span)
  if (!block) throw new Error(state.t.insertReloaded)
  return { from: current.file.anchor(block.from), to: current.file.anchor(block.to, -1) }
}

function resolvedRange(current, range) {
  const from = current.file.resolve(range.from)
  const end = current.file.resolve(range.to)
  if (from === null || end === null || end <= from) throw new Error(state.t.insertReloaded)
  const blocks = sourceBlocks(current.view.state, state.cm, end)
  const index = blocks.findIndex((block) => block.from <= from && end <= block.to)
  if (index < 0 || isFrontmatter(blocks[index])) throw new Error(state.t.insertReloaded)
  if (range.line) {
    const line = current.view.state.doc.lineAt(from)
    if (end > line.to || !/^\/\S*$/.test(line.text)) throw new Error(state.t.insertReloaded)
    return { from: line.from, to: line.to, line: true, above: blocks[index - 1], below: blocks[index + 1] }
  }
  return { ...blocks[index], above: blocks[index - 1], below: blocks[index + 1] }
}

function blockAction(run) {
  return async () => {
    try { return await run() } catch (error) { showBanner(failureText(error), 'error', false, error) }
  }
}

// A block's actions are in the host's shared menu, the same one as the page's other right-clicks (Base UI: one submenu
// open at a time, hover intent, flipping at the window's edge, the keyboard). The handle stays while its menu is open.
// A pointer's press leaves the focus on the page, not on the handle (a keyboard's stays on the handle).
async function openBlockMenu(event) {
  const box = blockHandle.getBoundingClientRect()
  blockMenuOpen = true
  try { await blockAction(() => blockMenu(box))() } finally {
    blockMenuOpen = false
    if (event.detail > 0 && blockControls.contains(document.activeElement)) $('preview').focus({ preventScroll: true })
    scheduleBlockHandleHideUnlessHovered()
  }
}

// The host's shared menu at an App-local point, items as toggleMenu's; `children` open beside their row (the host's
// submenu: placed clear of its parent, scrolled and searchable when long). Resolves after the picked item has run.
async function sharedMenu(x, y, items) {
  const picked = await sharedPick(x, y, items)
  if (picked) await picked.run()
}

// The item picked in the host's shared menu, or null when it closed without one.
async function sharedPick(x, y, items, file, fileRow) {
  const picks = new Map()
  const entries = (list) => list.map((given) => {
    const item = Array.isArray(given) ? { text: given[0], run: given[1], ask: given[2] } : given
    if (item.separator) return { type: 'separator' }
    const id = fileRow && item.desktopId ? item.desktopId : String(picks.size)
    picks.set(id, item)
    const nested = typeof item.children === 'function' ? item.children() : item.children
    return {
      id, label: item.text,
      ...(item.disabled ? { enabled: false } : {}),
      ...(item.checked === undefined ? {} : { checked: item.checked }),
      ...(item.ask || item.danger ? { danger: true } : {}),
      ...(item.title ? { title: item.title } : {}),
      ...(item.person ? { person: item.person } : {}),
      ...(item.program ? { program: item.program } : {}),
      // API 61: rare (the host folds it under 更多), the name it takes alone in place of its submenu, its key.
      ...(item.fold ? { fold: true } : {}),
      ...(item.alone ? { alone: item.alone } : {}),
      ...(item.hotkey ? { hotkey: item.hotkey } : {}),
      ...(nested ? { items: entries(nested) } : {}),
    }
  })
  const picked = await gugu.showContextMenu({ x, y, items: entries(items), ...(fileRow ? { file: fileRow, fileRow: true } : file ? { file } : {}) })
  return picks.get(picked) ?? null
}

function changeBlock(current, range, change, userEvent = 'input.complete') {
  const view = current.view
  if (state.current !== current || current.file.readOnly || !view || view.state.readOnly) return
  try {
    const at = resolvedRange(current, range)
    const edit = change(view.state.doc, at)
    if (!edit) return
    const { changes, head } = edit
    view.dispatch({ changes, selection: { anchor: head }, effects: state.cm.EditorView.scrollIntoView(head, { y: 'center' }), userEvent })
    if (state.mode === 'preview') setMode(narrowPane?.matches ? 'edit' : 'split')
    view.focus()
    hideBlockHandle(true)
  } catch (error) {
    showBanner(failureText(error), 'error', false, error)
  }
}

function insertionItems(current, range, below = true) {
  const insert = (text, caret = 0, kind) => changeBlock(current, range, (doc, at) => {
    const from = below ? at.to : at.from
    const list = (kind === 'list' || kind === 'todo') && listInsertion(current.view.state, state.cm, at, kind, text)
    const after = doc.sliceString(at.to)
    const trailing = /^\n*/.exec(after)[0].length
    const prefix = below ? list ? list.prefix : '\n\n' : ''
    const suffix = after.length === trailing ? (trailing ? '' : '\n') : '\n'.repeat(Math.max(0, 2 - trailing))
    return { changes: { from, to: at.to, insert: prefix + (list ? list.text : text) + suffix }, head: from + prefix.length + caret + (list ? list.offset : 0) }
  })
  return INSERT_BLOCKS.map((item) => ({
    text: state.t[item.label],
    disabled: !item.text && (!current.entry.chat || !canWrite() || state.uploading),
    run: blockAction(async () => {
      if (item.text !== undefined) return insert(item.text, item.caret, item.id)
      const arrived = await uploadFiles({ chat: current.entry.chat, ...(current.entry.parentId ? { folder: current.entry.parentId } : {}) })
      if (!arrived?.length) return
      insert(arrived.map((entry) => `${item.id === 'image' && (entry.contentType || '').startsWith('image/') ? '!' : ''}[${markdownLiteral(entry.name)}](gugu-file://${entry.id})`).join('\n\n'))
    }),
  }))
}

function blockMenu(box) {
  const current = state.current, block = handleBlock
  const span = block?.span
  if (!current?.view || current.previewPending || !span) return
  const t = state.t, range = blockRange(current, span)
  const at = resolvedRange(current, range)
  const move = (down) => changeBlock(current, range, (doc, block) => {
    const neighbor = down ? block.below : block.above
    return neighbor && !isFrontmatter(neighbor) ? moveBlock(doc, block, neighbor, down) : null
  }, 'move')
  const pick = () => {
    const at = resolvedRange(current, range), doc = current.view.state.doc
    return { text: doc.sliceString(at.from, at.to), lines: [doc.lineAt(at.from).number, doc.lineAt(at.to).number] }
  }
  const edits = [
    { text: t.insertBelow, children: () => insertionItems(current, range) },
    { text: t.turnInto, children: ['heading', 'list', 'quote', 'code'].map((kind) => ({
      text: t[INSERT_BLOCKS.find((item) => item.id === kind).label],
      run: () => changeBlock(current, range, (doc, at) => {
        const changes = turnBlockChanges(current.view.state, state.cm, at, kind)
        const content = changes.find((change) => change.from === at.from)?.to ?? at.from
        return { changes, head: state.cm.state.ChangeSet.of(changes, doc.length).mapPos(content, 1) }
      }),
    })) },
    [t.duplicateBlock, () => changeBlock(current, range, (doc, at) => ({ changes: { from: at.to, insert: `\n\n${doc.sliceString(at.from, at.to)}` }, head: at.to + 2 }))],
    { text: t.moveBlockUp, disabled: !at.above || isFrontmatter(at.above), run: () => move(false) },
    { text: t.moveBlockDown, disabled: !at.below, run: () => move(true) },
    [t.deleteBlock, () => changeBlock(current, range, (_doc, at) => {
      const from = at.below ? at.from : at.above ? at.above.to : at.from
      return { changes: { from, to: at.below ? at.below.from : at.to, insert: '' }, head: from }
    }, 'delete')],
    { separator: true },
  ]
  return sharedMenu(box.left, box.bottom + 4, [
    ...(!current.file.readOnly && !current.view.state.readOnly ? edits : []),
    ...blockLinks(current, pick),
  ])
}

function blockLinks(current, pick) {
  return [
    ...(inCopy(current.entry) ? [] : [[state.t.copyBlockLink, blockAction(() => { const p = pick(); return copyLink(current.entry, placeOf(current.file.text, p.lines[0], p.lines[1])) })]]),
    [state.t.cite, blockAction(() => cite(current, [{ lines: pick().lines, text: '' }]))],
  ]
}

// A right click on the file is the host's file menu (API 68): with it go the person's real selection in that pane, if any,
// and apart from it the place under the pointer (the reading's block, the source's line), where its gugu URL points.
function contentMenu(event, inPreview) {
  const current = state.current
  if (!current || current.previewPending) return
  // Touch selects text. A phone reading view can receive contextmenu before selectionchange, even without pointerType.
  if (event.pointerType === 'touch' || (inPreview && !event.pointerType && touchPane?.matches)) return
  // On a Mac a right press on a word outside the selection selects it, as the system's menu does (taken over here).
  const view = current.view, at = !inPreview && view ? view.posAtCoords({ x: event.clientX, y: event.clientY }) : null
  if (at !== null && /Mac/.test(navigator.platform) && !view.state.selection.ranges.some((range) => !range.empty && range.from <= at && at <= range.to)) {
    const word = view.state.wordAt(at)
    if (word) view.dispatch({ selection: { anchor: word.from, head: word.to } })
  }
  const picks = picksInPreview === inPreview ? state.picks.filter((pick) => pick.lines && pick.text) : []
  event.preventDefault()
  // A text file's lines are its places (each with its fingerprint, found again once the file changes); a JSON view's lines
  // are not the file's, so its words go alone and the link is the file's.
  const placed = current.file.type === 'text' || current.file.type === 'source'
  const placeAt = ([first, last]) => ({ at: Object.fromEntries(Object.entries(placeOf(current.file.text, first, last)).map(([key, value]) => [key, String(value)])) })
  const under = !placed ? null : inPreview ? readingBlock(event.target) : at === null ? null : [view.state.doc.lineAt(at).number, view.state.doc.lineAt(at).number]
  void gugu.showContextMenu({
    x: event.clientX, y: event.clientY, items: [], file: current.entry,
    ...(picks.length ? { selection: {
      text: picks.map((pick) => pick.text).join('\n'),
      ...(placed ? { places: picks.slice(0, 8).map(({ lines }) => placeAt(lines)) } : {}),
      ...(current.file.type === 'text' ? {} : { code: true }),
    } } : {}),
    ...(under ? { place: placeAt(under) } : {}),
  }).catch((error) => showBanner(failureText(error), 'error', false, error))
}

// The source lines of the reading's top-level block under a point.
function readingBlock(target) {
  let block = target instanceof Element ? target.closest('[data-line]') : null
  const root = $('preview-doc').firstElementChild
  if (!block || !root?.contains(block)) return null
  while (block.parentElement !== root) block = block.parentElement
  const span = spanOf(block.dataset.line)
  return span && span[1] <= state.current.file.text.split('\n').length ? span : null
}

function blockCompletions(current, cm) {
  return cm.markdownLanguage.data.of({ autocomplete: (context) => {
    if (current.file.readOnly || context.state.readOnly) return null
    const line = context.state.doc.lineAt(context.pos)
    if (context.pos !== line.to || !/^\/\S*$/.test(line.text)) return null
    for (let node = cm.language.syntaxTree(context.state).resolveInner(context.pos, -1); node; node = node.parent) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock' || isFrontmatter(node)) return null
    }
    const range = { from: current.file.anchor(line.from), to: current.file.anchor(line.to, -1), line: true }
    const items = insertionItems(current, range, false).filter((item) => !item.disabled)
    return { from: line.from + 1, validFor: (filter, _from, to, state) => !/\s/.test(filter) && state.doc.lineAt(to).text === `/${filter}`, options: items.map((item, index) => ({ label: item.text, boost: items.length - index, type: 'keyword', apply: () => { cm.autocomplete.closeCompletion(current.view); void item.run() } })) }
  } })
}

// A task ticked in the reading page ticks its line in the source: that line's `[ ]` / `[x]`, nothing else.
function tickTask(event) {
  const box = event.target
  if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox' || !$('preview').contains(box)) return
  const view = state.current?.view
  const n = spanOf(box.closest('li[data-line]')?.dataset.line)?.[0]
  const line = view && n && n <= view.state.doc.lines ? view.state.doc.line(n) : null
  const mark = line && /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)[ xX]\]/.exec(line.text)
  if (!mark || view.state.readOnly) {
    box.checked = !box.checked
    return
  }
  const at = line.from + mark[1].length
  view.dispatch({ changes: { from: at, to: at + 1, insert: box.checked ? 'x' : ' ' } })
}

// The source reads like writing (owner 10-30, folder-docs): the body font, headings by their level, the marks (#, **, >,
// a link's address, front matter) faded, no underlines; in the theme's own colours, so dark reads as well as light (the
// default style's active line and links were light-theme colours on a dark page). Line numbers: style.css (编辑 hides them).
// With them, basicSetup's find box as the code view has it, its words in the reader's language.
function editorTheme(cm, prose = true) {
  const words = cm.EditorState.phrases.of(state.t.codePhrases)
  const look = cm.EditorView.theme({
    '&': { height: '100%', color: 'var(--em-foreground)', backgroundColor: 'transparent' },
    '.cm-scroller': prose ? { fontFamily: 'var(--em-font-sans)', fontSize: '15px', lineHeight: '1.7' } : { fontFamily: 'var(--em-font-mono)', fontSize: '13px', lineHeight: '20px' },
    '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--em-foreground-passive)', border: 'none' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
    '.cm-activeLineGutter': { color: 'var(--em-foreground-muted)' },
    '.cm-selectionMatch': { backgroundColor: 'var(--em-hover)' },
    '&.cm-focused': { outline: 'none' },
  })
  if (!prose) return [words, look, cm.code.findBox, cm.code.highlighting]
  const { tags: t } = cm.lezerHighlight
  const writing = cm.language.HighlightStyle.define([
    { tag: t.heading1, fontSize: '1.5em', fontWeight: '600' },
    { tag: t.heading2, fontSize: '1.25em', fontWeight: '600' },
    { tag: [t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: '600' },
    { tag: [t.processingInstruction, t.contentSeparator, t.url], color: 'var(--em-foreground-passive)' },
    { tag: t.meta, color: 'var(--em-foreground-passive)', fontFamily: 'var(--em-font-mono)', fontSize: '0.8125em' },
    { tag: t.strong, fontWeight: '600' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.strikethrough, textDecoration: 'line-through' },
    { tag: t.link, color: 'var(--em-foreground-info)' },
    { tag: t.monospace, fontFamily: 'var(--em-font-mono)', fontSize: '0.875em' },
  ])
  return [words, look, cm.code.findBox, cm.language.syntaxHighlighting(writing)]
}

// JSON files are live objects in the open file (a Y.Map), not text: they are shown as indented text,
// edited as text, and applied key by key — only the keys this person changed are written, so a key
// someone else changed meanwhile keeps their value (same key: last writer wins, as the API says).
function mountJson(current) {
  const { file } = current
  current.tabId = state.ctx.tabId
  current.saidDirty = false
  document.body.dataset.kind = 'json'
  const pretty = () => JSON.stringify(file.toJSON(), null, 2)
  editorKit().then((cm) => {
    if (state.current !== current) return
    let base = file.toJSON()
    // Update listeners run inside dispatch, so a flag set around our own reload tells it from typing.
    let reloading = false
    const view = new cm.EditorView({
      parent: $('editor'),
      doc: pretty(),
      extensions: [
        cm.basicSetup,
        cm.json(),
        cm.EditorView.lineWrapping,
        editorTheme(cm, false),
        selectionWatch(cm),
        cm.EditorState.readOnly.of(file.readOnly),
        cm.EditorView.updateListener.of((update) => {
          if (!update.docChanged || reloading) return
          if (!current.saidDirty) showDirty(current, true)
        }),
      ],
    })
    current.view = view
    const load = () => {
      base = file.toJSON()
      reloading = true
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: pretty() } })
      } finally {
        reloading = false
      }
      showDirty(current, false)
      if (state.current === current) hideBanner()
    }
    current.offs.push(file.onChange(({ local, entry }) => {
      if (local || entry) return
      if (!current.saidDirty) load()
      else if (state.current === current) showBanner(state.t.jsonRemote, 'info')
    }))
    current.jsonApply = () => {
      let next
      try {
        next = JSON.parse(view.state.doc.toString())
      } catch (error) {
        showBanner(fmt(state.t.jsonInvalid, { e: error.message }), 'error')
        return
      }
      if (!next || typeof next !== 'object' || Array.isArray(next)) {
        showBanner(state.t.jsonNotObject, 'error')
        return
      }
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
      file.transact(() => {
        for (const key of Object.keys(base)) if (!(key in next)) file.data[key] = undefined
        for (const [key, value] of Object.entries(next)) if (!same(base[key], value)) file.data[key] = value
      })
      load()
    }
    current.jsonDiscard = load
  })
}
function watchStatus(current) {
  const { file } = current
  current.offs.push(file.onChange((event) => {
    if (!event.entry || state.current !== current || !current.entry.detailsPending) return
    current.entry = file.entry
    state.shown = current.entry
    renderDocInfo(current.entry)
  }))
  const show = (status) => {
    if (state.current !== current) return
    const t = state.t
    syncBlockControls()
    const badge = $('doc-status')
    badge.dataset.status = status
    badge.textContent = file.readOnly && status === 'online' ? t.readOnly : status === 'offline' ? t.offline : ''
    showSyncWord()
    if (status === 'gone') goneState(current)
    else if (status === 'offline') showBanner(t.offline, 'info')
    else if (file.readOnlyReason === 'no-live-documents') showBanner(t.documentSnapshot, 'info', true)
    else if (file.readOnlyReason === 'stored-bytes') showBanner(t.storedTextReadOnly, 'info', true)
    else if (!$('banner').dataset.sticky) hideBanner()
  }
  // Ordinary edits and their confirmations stay quiet; read-only and offline still need saying.
  current.offs.push(file.onStatus(show))
  // A refused change (too large, rate-limited) is the runtime's to say, for every App alike (A6).
  show(file.status)
}

// Gone: deleted, removed from the chat, capability withdrawn. The text stays readable; editing stops.
function goneState(current) {
  hideBlockHandle(true)
  showBanner(state.t.gone, 'error', true)
  const text = current.file.type === 'text' ? current.file.text : JSON.stringify(current.file.toJSON(), null, 2)
  current.unbind?.()
  current.unbind = null
  current.view?.destroy()
  const cm = state.cm
  if (cm) {
    current.view = new cm.EditorView({
      parent: $('editor'),
      doc: text,
      extensions: [cm.basicSetup, current.file.type === 'text' ? markdownSupport(cm) : cm.json(), cm.EditorView.lineWrapping, editorTheme(cm, current.file.type === 'text'), selectionWatch(cm), cm.EditorState.readOnly.of(true), cm.EditorView.editable.of(false)],
    })
  }
  document.body.classList.add('gone')
  syncBlockControls()
  refreshList()
}

function watchPresence(current) {
  const render = (others) => {
    if (state.current !== current) return
    // The host's avatar of each one here, ringed in their presence colour (the colour their cursor is drawn in).
    const chips = others.map((peer) => {
      const chip = document.createElement('gugu-avatar')
      chip.className = 'peer'
      chip.setAttribute('user', peer.userId)
      chip.setAttribute('size', 'xs')
      chip.setAttribute('label', peer.name || peer.userId.slice(0, 6))
      chip.style.setProperty('--peer', peer.color)
      chip.title = peer.name || peer.userId
      return chip
    })
    $('peers').replaceChildren(...chips)
  }
  current.offs.push(current.file.presence.onChange(render))
  render(current.file.presence.others)
}

// ─── panes and messages ─────────────────────────────────────────────────────

function showDoc(entry) {
  reveal()
  document.body.classList.remove('gone', 'json-dirty', 'binary')
  const badge = $('doc-status')
  badge.textContent = ''
  delete badge.dataset.status
  $('doc-sync').textContent = ''
  document.body.dataset.state = 'doc'
  $('doc-title').textContent = entry.name
  $('doc-message').hidden = true
  showEntry(entry)
  void showDocPath(entry)
}

// A working copy's root, from what its top lists: an entry says its path there and its path on the disk.
async function workingCopyRoot(workspace) {
  if (state.rootOf?.workspace === workspace) return state.rootOf.root
  const listed = await gugu.files.list({ workspace, folder: '' }).catch(() => [])
  const known = listed.find((entry) => entry.absolutePath?.endsWith(entry.id))
  const root = known ? known.absolutePath.slice(0, -known.id.length - 1) : null
  if (root) state.rootOf = { workspace, root }
  return root
}

// A list's entry says where it is; a file a host opened says it by its id, or by the working copy's root as a list told it.
function absolutePathOf(entry) {
  if (entry.absolutePath) return entry.absolutePath
  if (/^([/\\]|[A-Za-z]:[/\\])/.test(entry.id)) return entry.id
  return state.rootOf?.workspace === entry.workspace ? `${state.rootOf.root}/${entry.id}` : null
}

// The real place of the file a host opened here: a folder inside its working copy is a way to that folder in the list.
async function showDocPath(entry) {
  const nav = $('doc-path')
  nav.hidden = true
  nav.replaceChildren()
  fitDocPath()
  if (!entry.workspace || !document.body.classList.contains('host-opened')) return
  const root = await workingCopyRoot(entry.workspace)
  const path = absolutePathOf(entry)
  if (!path || state.current?.entry.id !== entry.id) return
  const separator = path.includes('\\') && !path.includes('/') ? '\\' : '/'
  const parts = path.split(separator)
  parts.pop()
  nav.title = path
  parts.forEach((part, index) => {
    const joined = parts.slice(0, index + 1).join(separator)
    // The machine's top is `/` or a drive's root `C:\`: a bare `C:` is no path above the copy, it is the drive's current folder.
    const here = !joined || /^[A-Za-z]:$/.test(joined) ? joined + separator : joined
    // A folder above the working copy is listed by its path there (`@@@above-the-copy`).
    const folder = root && (here === root || here.startsWith(root + separator)) ? here.slice(root.length + 1).split(separator).join('/') : here
    // The machine's top is its own segment, written as the list's path line writes it: `/ Users / mac1 /`.
    const segment = Object.assign(document.createElement('button'), { type: 'button', textContent: part || separator, onclick: () => void gugu.files.openWith({ workspace: entry.workspace, folder }).catch((error) => showBanner(failureText(error), 'error', true)) })
    nav.append(segment)
    if (part) nav.append(Object.assign(document.createElement('span'), { className: 'doc-path-sep', textContent: separator }))
  })
  nav.hidden = false
  fitDocPath()
}

// @@@doc-path-fit - the file's name is cut last (design review 12-06): where the row is short, the path's folders after
// its top go into one 「…」 from the left; only when all of them are in it does the name give way (.doc-name-cut).
function fitDocPath() {
  const nav = $('doc-path')
  const head = nav.closest('.doc-head')
  nav.querySelector('.doc-path-more')?.remove()
  head.classList.remove('doc-name-cut')
  head.classList.toggle('doc-path-shown', !nav.hidden)
  const folders = []
  for (const el of nav.children) {
    el.hidden = false
    if (el.tagName === 'BUTTON') folders.push([el])
    else folders.at(-1)?.push(el)
  }
  if (nav.hidden || folders.length < 2) return
  const overflows = () => [...nav.children].reduce((width, el) => width + el.getBoundingClientRect().width, 0) > nav.clientWidth + 1
  if (!overflows()) return
  const more = Object.assign(document.createElement('span'), { className: 'doc-path-more' })
  more.append('…', Object.assign(document.createElement('span'), { className: 'doc-path-sep', textContent: folders[1].at(-1).textContent }))
  folders[0].at(-1).after(more)
  for (const folder of folders.slice(1)) {
    for (const el of folder) el.hidden = true
    if (!overflows()) return
  }
  head.classList.add('doc-name-cut')
}

function showDocMessage(message) {
  reveal()
  document.body.dataset.state = 'message'
  $('doc-path').hidden = true
  document.body.classList.remove('json-dirty')
  $('doc-title').textContent = ''
  $('doc-status').textContent = ''
  $('doc-sync').textContent = ''
  $('doc-message').hidden = false
  $('doc-message').textContent = message
  showEntry(null)
}

function renderPhoneTextActions() {
  const entry = phoneChatFilePreview() ? state.shown : null
  const meta = $('phone-text-meta')
  const extension = entry && /\.([A-Za-z0-9]{1,8})$/.exec(entry.name)?.[1]?.toUpperCase()
  document.body.classList.toggle('phone-chat-plain-text', extension === 'TXT')
  meta.textContent = entry ? [extension, sizeOf(entry.size)].filter(Boolean).join(state.t.metadataSeparator) : ''
  meta.hidden = !meta.textContent
  for (const [id, label, visible] of [
    ['phone-text-share', state.t.forward, !!entry && canForward()],
    ['phone-text-download', state.t.download, !!entry],
  ]) {
    const button = $(id)
    button.hidden = !visible
    button.title = label
    button.setAttribute('aria-label', label)
  }
}

function showEntry(entry) {
  state.shown = entry
  renderChrome()
  $('more').hidden = !entry
  closeMenu()
  renderDocInfo(entry?.detailsPending ? null : entry)
}

// Under the header: creation, editing, and the messages the file came from. The App cannot read those
// messages (D-22); a click asks the host to show one in its chat (gugu.showMessage).
function renderDocInfo(entry) {
  const t = state.t
  const parts = []
  const activity = activityOf(entry).join(state.t.metadataSeparator)
  if (activity) parts.push(Object.assign(document.createElement('span'), { className: 'file-activity', textContent: activity, title: activity }))
  const sources = entry?.sourceMessageIds ?? []
  if (sources.length) {
    const box = document.createElement('span')
    box.className = 'sources'
    box.append(`${t.sources}:`)
    sources.forEach((id, i) => {
      const link = document.createElement('button')
      link.type = 'button'
      link.className = 'source'
      link.dataset.messageId = id
      link.textContent = fmt(t.source, { n: i + 1 })
      link.onclick = () =>
        gugu.showMessage(id).catch((error) => showBanner(error.code === 'not-found' ? t.sourceGone : failureText(error), 'error'))
      box.append(link)
    })
    parts.push(box)
  }
  $('doc-title').title = activity
  $('doc-info').replaceChildren(...parts)
  $('doc-info').hidden = parts.length === 0
}

// Said on the page the person is on (F32: one page at a time) — the file's line on the file, the list's own line on the
// list: the list page does not draw the file's pane, its line included.
// A machine's trouble, by its name: what it said (its device id too) stays in the logs. Null for any other failure.
function machineSays(error) {
  const { machine } = error.detail ?? {}
  if (error.code === 'machine-outdated') return fmt(state.t.machineOutdated, { machine })
  return error.code === 'unavailable' && machine ? fmt(state.t.machineUnreachable, { machine }) : null
}

// `unavailable` with no machine named: gugu could not take it just now (its window was not ready) — said in words, not the host's English.
// Only that one, with nothing more said (no machine, no reason such as `transfer-full`), is tried again by itself.
const notNowFailure = (error) => error.code === 'unavailable' && !error.detail
// `no-live-documents`: this installation runs no document service, the same answer every time — said so, with no Retry.
const noLiveDocuments = (error) => error.code === 'unavailable' && error.detail?.reason === 'no-live-documents'
// A folder rule refused the write (`detail.reason: 'folder-rule'`): what its author wrote for people, or the statement itself.
const ruleSays = (error) => error.detail?.reason === 'folder-rule'
  ? fmt(state.t.ruleDenied, { said: error.detail.message ?? error.detail.rule, line: error.detail.line }) : null
const failureText = (error) => machineSays(error) ?? ruleSays(error)
  ?? (noLiveDocuments(error) ? state.t.noLiveDocuments : error.code === 'unavailable' ? state.t.notNow : fmt(state.t.failed, { e: error.message }))

// What the App says. Something that just happened (saved, copied, refused, failed) is a card floating over the bottom
// of the page, with the host's mark for its kind: a person closes it, and one that is not a failure leaves by itself
// (not while the pointer is on it). The list keeps as much room below its last row as the card takes, so no row is
// under it. `sticky` is a note about the open file as it stays (read-only, moved), a line above it. `error`: what
// failed, when this says a failure: one a folder rule refused comes with the way to its rules.
const NOTICE_MS = 5000
let noticeLeaving = 0
const uiIcon = (name) => {
  const icon = document.createElement('gugu-icon')
  icon.setAttribute('name', name)
  return icon
}
// As tall as the card and its distance from the bottom, while a card is over the list; the card's text may wrap.
const noticeRoom = () => {
  const card = $('list-banner')
  const over = !card.hidden && card.dataset.kind === 'notice'
  $('file-list').style.setProperty('--notice-room', over ? `${card.offsetHeight + 16}px` : '0px')
}
const noticeSize = window.ResizeObserver ? new ResizeObserver(noticeRoom) : null
function showBanner(message, tone, sticky = false, error = null) {
  const banner = document.body.classList.contains('show-doc') || document.body.classList.contains('no-list') ? $('banner') : $('list-banner')
  clearTimeout(noticeLeaving)
  banner.hidden = false
  banner.dataset.tone = tone
  banner.dataset.kind = sticky ? 'note' : 'notice'
  if (sticky) banner.dataset.sticky = '1'
  else delete banner.dataset.sticky
  banner.textContent = message
  banner.onpointerenter = banner.onpointerleave = null
  if (sticky) return noticeRoom()
  const mark = uiIcon(tone === 'error' ? 'alert-triangle' : 'check-circle-2')
  mark.className = 'banner-mark'
  banner.prepend(mark)
  if (error && ruleSays(error) && state.ctx?.chat?.id) {
    const rules = document.createElement('button')
    rules.type = 'button'
    rules.className = 'banner-action'
    rules.textContent = state.t.rulesSee
    rules.onclick = () => void showRulesDialog(error.detail)
    banner.append(' ', rules)
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'banner-close icon'
  close.setAttribute('aria-label', state.t.close)
  close.append(uiIcon('x'))
  close.onclick = hideBanner
  banner.append(close)
  noticeSize?.observe(banner)
  noticeRoom()
  if (tone === 'error') return
  const leave = () => { noticeLeaving = setTimeout(() => { if (banner.dataset.kind === 'notice') hideBanner() }, NOTICE_MS) }
  banner.onpointerenter = () => clearTimeout(noticeLeaving)
  banner.onpointerleave = leave
  leave()
}

function hideBanner() {
  clearTimeout(noticeLeaving)
  for (const banner of [$('banner'), $('list-banner')]) {
    banner.hidden = true
    delete banner.dataset.sticky
  }
  noticeRoom()
}

// Side by side needs room (style.css hides its button when narrow): there the choice is Source or Preview, and a
// person who chose side by side reads the preview until the pane is wide again (主人 10-01).
const narrowPane = window.matchMedia?.('(max-width: 640px)') ?? null
const touchPane = window.matchMedia?.('(hover: none) and (pointer: coarse)') ?? null

const readInHost = () => !!state.current && /\.(html?|csv|svg)$/i.test(state.current.entry.name)

/** 「创建可写副本」: a read-only file's copy, beside it, opened in a new tab — the copy is the one to change. */
async function writableCopyOf(entry) {
  try {
    const copy = await gugu.files.copy(entry)
    await openFile(copy, 'newTab')
  } catch (error) {
    showBanner(failureText(error), 'error', false, error)
  }
}

function setMode(mode) {
  // These are read in the host's file preview: their tab is there, one page of the same file.
  if (mode === 'preview' && readInHost()) {
    void gugu.files.openWith(state.current.entry).catch((error) => showBanner(error?.message ?? String(error), 'error', true))
    return
  }
  state.mode = mode
  applyMode()
}

/** The pencil's icon and words for the file shown: true when it makes a writable copy (`copiesToChange`), not an editor. */
function labelPencil() {
  const copyInstead = !!state.current && copiesToChange(state.current.entry)
  const edit = $('mode-edit')
  edit.title = copyInstead ? state.t.writableCopy : state.t.edit
  edit.setAttribute('aria-label', edit.title)
  edit.querySelector('gugu-icon')?.setAttribute('name', copyInstead ? 'copy' : 'pencil')
  return copyInstead
}

function applyMode() {
  const mode = narrowPane?.matches && state.mode === 'split' ? 'preview' : state.mode
  document.body.dataset.mode = mode
  // One toggle: it shows where a press goes — to editing while reading, to reading otherwise; 对照 is a ⋯ item. A
  // read-only file is never edited: its ✎ makes a writable copy instead, shown in either mode, where it can
  // (`copiesToChange`); where it cannot (one outside a working copy, not UTF-8, another machine's) it has none.
  const copyInstead = labelPencil()
  $('mode-edit').hidden = copyInstead ? false : mode !== 'preview' || readInHost() || !!state.current?.file?.readOnly
  $('mode-preview').hidden = mode === 'preview' && !readInHost()
  $('mode-split').hidden = true
  document.body.classList.toggle('read-in-host', readInHost())
  if (mode !== 'edit' && state.current?.previewDeferred) state.current.drawPreview()
  syncBlockControls(true)
  showSyncWord()
  // The pane a selection was in may be hidden now (reading's, once editing): its bar goes with it.
  requestAnimationFrame(placeSelection)
}

/**
 * What becomes of an edit, said beside 只读 / 离线 (design review 12-05): a live text is shared as it is typed (实时同步,
 * while it is being edited); a change that waits for Apply is 未应用 until it is applied or discarded, 正在应用… while
 * Apply writes it. Nothing otherwise.
 */
function showSyncWord() {
  const current = state.current
  const t = state.t
  const said = !!$('doc-status').textContent
  const live = !!current?.liveText && current.file.status === 'online' && !current.file.readOnly && document.body.dataset.mode !== 'preview'
  // A save on its way (a chat file's goes up to the server: seconds when it is slow) is said, and not pressed again meanwhile.
  const saving = !!current?.source?.saving
  $('json-apply').disabled = saving
  $('json-discard').disabled = saving
  $('doc-sync').textContent = said || !current ? '' : saving ? t.applying : document.body.classList.contains('json-dirty') ? t.notApplied : live ? t.liveSync : ''
}

// Every menu of the page is the host's shared menu (the same surface, rows, submenus and keyboard as the rest of the app,
// on a desktop and on a phone), below the control or at the pointer. A press on the control while its menu is open closes it.
// An item that asks first (`ask`: Delete) says its question in a menu of its own, in red.
// An item: `[text, run, ask]`, or `{ text, run, ask, checked, disabled, title, person, children }`; `{ separator: true }`
// sets groups apart. A `checked` one is one of a choice; `person` (a member's id) is drawn as that member.
function toggleMenu(anchor, items, { file, ...context } = {}) {
  const again = state.menuAnchor === anchor || state.menuPressed === anchor
  state.menuPressed = null
  closeMenu()
  if (again) return
  const box = anchor.getBoundingClientRect()
  const at = context.point ?? { x: box.left, y: box.bottom + 4 }
  const opened = state.menuOpened = {}
  state.menuAnchor = anchor
  anchor.setAttribute('aria-expanded', 'true')
  void sharedPick(at.x, at.y, items, file, context.fileRow).then(async (picked) => {
    if (state.menuOpened !== opened) return
    closeMenu()
    if (picked?.ask) return toggleMenu(anchor, [{ text: picked.ask, danger: true, run: picked.run }], { ...context, fileRow: undefined })
    try { await picked?.run() } catch (error) { showBanner(failureText(error), 'error', false, error) }
  }, (error) => showBanner(failureText(error), 'error', false, error))
}

// ─── 多选 ───────────────────────────────────────────────────────────────────
// Explicit checkboxes pick, Shift picks a range, and a frame picks rows across the list's empty space. The phone's explicit selection
// mode shows a separate checkbox column; a long press opens the same row menu. While anything is
// picked a press picks too. What is picked can be downloaded at once, made temporary or kept, and found in the chat one
// message after another. Folders are not picked; a change of folder, kind or filter lets go of all.

function pickable(li, entry) {
  const box = document.createElement('button')
  box.type = 'button'
  box.className = 'file-pick'
  box.setAttribute('role', 'checkbox')
  box.setAttribute('aria-label', state.t.pick)
  box.setAttribute('aria-checked', String(state.picked.has(entry.id)))
  box.onclick = (event) => {
    event.stopPropagation()
    pick(entry.id, event.shiftKey ? 'range' : 'toggle')
  }
  li.prepend(box)
  if (state.picked.has(entry.id)) li.classList.add('picked')
}

// Explicit open gestures win; Shift selects a range and an unmodified press toggles while selection is active.
function pressFile(entry, event) {
  if (event?.altKey || event?.ctrlKey || event?.metaKey || event?.button === 1) return openFile(opened(entry), event.altKey ? 'beside' : 'newTab')
  if (event?.shiftKey) return pick(entry.id, 'range')
  if (state.picked.size || state.selecting) return pick(entry.id, 'toggle')
  state.pickFrom = entry.id
  return openFile(opened(entry), event?.altKey ? 'beside' : event?.ctrlKey || event?.metaKey || event?.button === 1 ? 'newTab' : 'navigate')
}

// @@@opened-row - the row a file was opened from keeps one background, the selected one, under the host's viewer and
// after it closes. Otherwise its fill is only hover and press: the viewer taking the pointer fades it out under the
// opening picture, and it comes back only when the pointer moves again — the row seen to flash while an image opens.
function opened(entry) {
  state.opened = entry.id
  for (const li of $('file-list').querySelectorAll('li[data-id]')) markOpened(li)
  return entry
}

// An opening image says so in its time slot, the time stepping aside; a row or grid cell without one wears it over its end.
function markOpened(li) {
  const opening = state.openingImage?.id === li.dataset.id
  for (const at of [li, li.querySelector('.file-cell[data-cell="when"]')].filter(Boolean)) {
    if (opening) at.dataset.opening = state.t.openingFile
    else delete at.dataset.opening
  }
  if (opening) li.setAttribute('aria-busy', 'true')
  else li.removeAttribute('aria-busy')
  if (state.opened === li.dataset.id) li.setAttribute('aria-current', 'true')
  else li.removeAttribute('aria-current')
}

function pick(id, how) {
  if (how === 'range' && state.pickFrom) for (const one of rangeOf(state.order, state.pickFrom, id)) state.picked.add(one)
  else if (state.picked.has(id)) state.picked.delete(id)
  else state.picked.add(id)
  if (how !== 'range') state.pickFrom = id
  state.locating = null
  renderPicks()
}

function clearPicks() {
  if (!state.picked.size && !state.locating && !state.selecting) return
  state.selecting = false
  state.picked.clear()
  state.locating = null
  renderPicks()
}

const pickedEntries = () => state.order.filter((id) => state.picked.has(id)).map((id) => state.entries.find((e) => e.id === id)).filter(Boolean)

// The same batch actions in the toolbar and the selection's context menu.
const pickedActions = () => [
  ...(canForward() ? [{ primary: true, text: inWorkspace() ? state.t.sendToChat : state.t.pickForward, run: () => forwardEntries(pickedEntries(), clearPicks) }] : []),
  { primary: true, text: state.t.pickDownload, run: downloadPicked },
  ...(!inWorkspace() && canWrite() ? [{ text: state.t.pickTemporary, run: () => keepPicked('temporary') }, { text: state.t.pickPermanent, run: () => keepPicked('permanent') }] : []),
  ...(!inWorkspace() ? [{ text: state.t.pickLocate, run: startLocate }] : []),
]

function pickAll() {
  state.picked = new Set(state.order.every((id) => state.picked.has(id)) ? [] : state.order)
  state.locating = null
  renderPicks()
}

// The rows say whether they are picked; the bar says how many, and what to do with them.
function renderPicks() {
  const t = state.t
  for (const li of $('file-list').querySelectorAll('li.file')) {
    const on = state.picked.has(li.dataset.id)
    li.classList.toggle('picked', on)
    li.setAttribute('aria-selected', String(on || state.current?.entry.id === li.dataset.id))
    li.querySelector('.file-pick')?.setAttribute('aria-checked', String(on))
  }
  const count = state.picked.size
  if (!count && !touchPane?.matches) state.selecting = false
  $('file-list').classList.toggle('selecting', state.selecting || count > 0)
  document.querySelector('aside.files').classList.toggle('has-picks', count > 0)
  const select = $('select-files')
  select.textContent = state.selecting || count ? t.pickDone : t.pick
  select.setAttribute('aria-pressed', String(state.selecting || count > 0))
  const checked = count && count === state.order.length ? 'true' : count ? 'mixed' : 'false'
  $('file-list').querySelector('.pick-all')?.setAttribute('aria-checked', checked)
  const bar = $('pick-bar')
  bar.hidden = count === 0
  if (!count) return void bar.replaceChildren()
  bar.replaceChildren(
    Object.assign(document.createElement('span'), { className: 'pick-count', textContent: fmt(t.picked, { n: count }) }),
    ...pickButtons(),
  )
}

// The desktop bar keeps the primary actions in sight. A phone has the whole bottom row for all actions.
function pickButtons() {
  const t = state.t
  const act = (text, run, more = {}) => Object.assign(document.createElement('button'), { type: 'button', textContent: text, onclick: run, ...more })
  const buttons = []
  const more = []
  const locating = state.locating
  for (const action of pickedActions()) {
    if (!action.primary && !touchPane?.matches) more.push(action)
    else if (!locating || action.run !== startLocate) buttons.push(act(action.text, action.run))
  }
  if (locating) buttons.push(
    act('‹', () => stepLocate(-1), { title: t.pickPrev, disabled: locating.at === 0 }),
    Object.assign(document.createElement('span'), { className: 'pick-at', textContent: fmt(t.pickLocateAt, { i: locating.at + 1, n: locating.ids.length }) }),
    act('›', () => stepLocate(1), { title: t.pickNext, disabled: locating.at === locating.ids.length - 1 }),
  )
  if (more.length) {
    const button = act('', () => toggleMenu(button, more), { title: t.more, ariaLabel: t.more, ariaHasPopup: 'menu', ariaExpanded: 'false' })
    button.append(uiIcon('more-horizontal'))
    buttons.push(button)
  }
  const close = act('', clearPicks, { className: 'pick-close', title: t.pickCancel, ariaLabel: t.pickCancel })
  close.append(uiIcon('x'))
  buttons.push(close)
  return buttons
}

// Download what is picked at once (API 20): one folder asked for them all on the desktop, the share sheet on the phone.
async function downloadPicked() {
  const entries = pickedEntries()
  if (!entries.length) return
  hideBanner()
  try {
    const saved = await gugu.files.download(entries)
    if (typeof saved === 'number' && saved > 0) showBanner(counted('savedFiles', { n: saved }), 'info')
  } catch (error) {
    showBanner(failureText(error), 'error', false, error)
  }
}

// Make what is picked temporary, or keep it: only the person's own cloud copies are asked for (one refusal would refuse
// the whole call); the rest are said apart.
async function keepPicked(how) {
  const t = state.t
  const { mine, notMine, noCopy } = keepable(pickedEntries())
  hideBanner()
  const said = []
  try {
    if (mine.length) said.push(fmt(t.keptFiles, { n: (await gugu.files.keep(mine, how))?.changed ?? mine.length }))
  } catch (error) {
    return void showBanner(error.code === 'denied' ? t.keepNotMine : failureText(error), 'error')
  }
  if (notMine.length) said.push(fmt(t.skippedNotMine, { n: notMine.length }))
  if (noCopy.length) said.push(fmt(t.skippedNoCopy, { n: noCopy.length }))
  await refreshList()
  showBanner(said.join(' '), 'info')
}

// 「在聊天中定位」 for a selection: their messages, oldest first, one after another (1/3 ‹ ›).
function startLocate() {
  const ids = pickedEntries()
    .filter((e) => e.sourceMessageIds?.length)
    .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0))
    .map((e) => e.sourceMessageIds[e.sourceMessageIds.length - 1])
  if (!ids.length) return void showBanner(state.t.noSources, 'info')
  state.locating = { ids: [...new Set(ids)], at: 0 }
  renderPicks()
  showSource(state.locating.ids[0])
}

function stepLocate(by) {
  const locating = state.locating
  if (!locating) return
  locating.at = Math.max(0, Math.min(locating.ids.length - 1, locating.at + by))
  renderPicks()
  showSource(locating.ids[locating.at])
}

// A frame dragged across the list's empty space picks every file it crosses (added to what is picked).
function lasso() {
  const list = $('file-list')
  let from = null
  let before = null
  const frame = $('lasso')
  list.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.pointerType !== 'mouse' || event.target.closest('li.file, button, input')) return
    from = { x: event.clientX, y: event.clientY }
    before = new Set(state.picked)
    list.setPointerCapture?.(event.pointerId)
  })
  list.addEventListener('pointermove', (event) => {
    if (!from) return
    const box = { left: Math.min(from.x, event.clientX), top: Math.min(from.y, event.clientY), right: Math.max(from.x, event.clientX), bottom: Math.max(from.y, event.clientY) }
    if (box.right - box.left < 4 && box.bottom - box.top < 4) return
    event.preventDefault()
    Object.assign(frame.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px` })
    frame.hidden = false
    state.picked = new Set(before)
    for (const li of list.querySelectorAll('li.file')) {
      if (!state.order.includes(li.dataset.id)) continue
      const r = li.getBoundingClientRect()
      if (r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top) state.picked.add(li.dataset.id)
    }
    renderPicks()
  })
  const end = () => {
    from = null
    frame.hidden = true
  }
  list.addEventListener('pointerup', end)
  list.addEventListener('pointercancel', end)
}

// ─── details ────────────────────────────────────────────────────────────────
// A file's details (⋯ › 详情): beside the list where the pane is wide, over it where it is narrow (style.css) — what the row
// says in full, where it is kept and for how long, with open, download and its message.
function showDetails(entry) {
  const t = state.t
  const same = state.details?.id === entry.id
  state.details = entry
  holdBack(backStepWanted())
  const panel = $('details')
  const head = document.createElement('div')
  head.className = 'details-head'
  const close = Object.assign(document.createElement('button'), { type: 'button', className: 'details-close', innerHTML: '<gugu-icon name="x"></gugu-icon>' })
  close.setAttribute('aria-label', t.close)
  close.onclick = () => closeDetails()
  head.append(Object.assign(document.createElement('h2'), { className: 'details-title', textContent: shownName(entry), title: entry.name }), close)
  const picture = fileMark(entry)
  picture.classList.add('details-picture')
  if (!thumbHere(entry)) picture.classList.add('details-badge')
  const actions = document.createElement('div')
  actions.className = 'details-actions'
  const act = (text, run) => Object.assign(document.createElement('button'), { type: 'button', textContent: text, onclick: run })
  actions.append(Object.assign(act(t.open, () => openFile(entry)), { className: 'primary' }), act(t.download, () => downloadEntry(entry)))
  if (entry.sourceMessageIds?.length) actions.append(act(t.showInChat, () => showSource(entry.sourceMessageIds[entry.sourceMessageIds.length - 1])))
  const facts = document.createElement('dl')
  facts.className = 'details-facts'
  const fact = (term, text, title) => {
    if (!text) return
    facts.append(Object.assign(document.createElement('dt'), { textContent: term }), Object.assign(document.createElement('dd'), { textContent: text, ...(title ? { title } : {}) }))
  }
  const dated = (iso) => (iso ? new Intl.DateTimeFormat(state.ctx?.locale || 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '')
  if (fileUnavailable(entry)) fact(t.d_status, t[unavailableState(entry)], unavailableReason(entry))
  fact(t.d_size, [sizeOf(entry.size), entry.suffix ? entry.suffix.slice(1).toUpperCase() : ''].filter(Boolean).join(state.t.metadataSeparator))
  // A working copy's file was made there, not uploaded.
  fact(inCopy(entry) ? t.d_created : t.d_by, [entry.createdBy && entry.createdBy.kind !== 'system' ? who(entry.createdBy) : '', dated(entry.createdAt)].filter(Boolean).join(state.t.metadataSeparator))
  if (entry.updatedAt && (!entry.createdAt || Date.parse(entry.updatedAt) - Date.parse(entry.createdAt) > 60_000)) {
    fact(t.d_edited, [entry.updatedBy ? who(entry.updatedBy) : '', dated(entry.updatedAt)].filter(Boolean).join(state.t.metadataSeparator))
  }
  const folders = []
  for (let at = state.entries.find((e) => e.id === entry.parentId); at; at = state.entries.find((e) => e.id === at.parentId)) folders.unshift(shownName(at))
  fact(t.d_where, [inCopy(entry) ? t.workingCopy : t.chatFolder, ...folders].join(' / '))
  if (entry.storedOn) fact(t.d_stored, `${machineOf(entry.storedOn)}${entry.storedOn.online === undefined ? '' : ` (${entry.storedOn.online ? t.machineOnline : t.machineOffline})`}`, storedOnText(entry.storedOn))
  // How long its cloud copy is kept: set here, by the uploader (file_storage_mark_as); to anyone else, why not.
  if (!fileUnavailable(entry) && entry.keep === null) fact(t.d_keep, t.noCopy)
  else if (!fileUnavailable(entry) && entry.keep) {
    const usable = entry.keep.mine && canWrite()
    const why = !entry.keep.mine ? t.keepNotMine : !canWrite() ? t.denied : t.keepTip
    const keep = Object.assign(document.createElement('div'), { className: 'kinds details-keep', role: 'group', title: why })
    keep.setAttribute('aria-label', t.d_keep)
    for (const [how, text] of [['temporary', t.keepTemporary], ['permanent', t.keepPermanent]]) {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: text, disabled: !usable, onclick: () => keepAs(entry, how) })
      button.setAttribute('aria-pressed', String((how === 'temporary') === !!entry.keep.expiresAt))
      keep.append(button)
    }
    const note = entry.keep.expiresAt ? fmt(t.clearsAt, { time: dated(entry.keep.expiresAt) }) : !usable ? why : ''
    const dd = document.createElement('dd')
    dd.append(keep, ...(note ? [Object.assign(document.createElement('div'), { className: 'details-note', textContent: note })] : []))
    facts.append(Object.assign(document.createElement('dt'), { textContent: t.d_keep }), dd)
  }
  panel.replaceChildren(head, picture, actions, facts)
  // On a phone the details are a sheet: pulled down by its head, it goes.
  head.onpointerdown = (down) => {
    if (down.pointerType === 'mouse') return
    const from = down.clientY
    head.onpointerup = (up) => {
      head.onpointerup = null
      if (up.clientY - from > 60) closeDetails()
    }
  }
  panel.hidden = false
  document.body.classList.add('has-details')
  if (!same) close.focus({ preventScroll: true })
}

function closeDetails() {
  state.details = null
  holdBack(backStepWanted())
  $('details').hidden = true
  $('details').replaceChildren()
  document.body.classList.remove('has-details')
}

function closeMenu() {
  state.menuAnchor?.setAttribute('aria-expanded', 'false')
  state.menuAnchor = null
}

// ─── start ──────────────────────────────────────────────────────────────────

function start() {
  const folder = document.querySelector('aside.files')
  const blank = (target) => target instanceof Element && !target.closest('li, button, input, nav')
  folder.addEventListener('contextmenu', (event) => {
    if (!blank(event.target)) return
    event.preventDefault()
    void folderContextMenu(event.clientX, event.clientY)
  })
  folder.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && !event.target.closest('input, textarea, [contenteditable]')) {
      event.preventDefault()
      state.picked = new Set(state.order)
      state.locating = null
      renderPicks()
      return
    }
    if (!(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) || !blank(event.target)) return
    event.preventDefault()
    const rect = event.target.getBoundingClientRect()
    void folderContextMenu(rect.left + 8, rect.top + 8)
  })
  lasso()
  // A word being composed (pinyin before it is chosen) is not searched for: what is chosen is (compositionend).
  $('filter').oninput = (event) => {
    if (!event.isComposing) setFilterText(event.target.value)
  }
  $('filter').addEventListener('compositionend', (event) => setFilterText(event.target.value))
  $('filter').onkeydown = (event) => { if (event.key === 'Escape') closeSearch() }
  $('filter-clear').onclick = () => { setFilterText(''); $('filter').focus() }
  $('search-cancel').onclick = () => closeSearch()
  // Left empty, the field goes (a press on 🔍 is that button's own, below).
  $('search').addEventListener('focusout', (event) => {
    if (!state.filter && !$('search').contains(event.relatedTarget) && event.relatedTarget !== $('search-toggle')) showSearch(false)
  })
  $('select-files').onclick = () => {
    if (state.selecting || state.picked.size) clearPicks()
    else { state.selecting = true; renderPicks() }
  }
  $('sort').onclick = () => sortMenu()
  for (const button of $('views').children) {
    button.onclick = () => {
      remember(`view.${state.kind}`, button.dataset.view)
      renderList()
    }
  }
  $('search-toggle').onclick = (event) => ($('search').hidden ? showSearch(true) : closeSearch(event.detail > 0))
  $('page-back').onclick = () => navigate(-1)
  // Upload is one of what 「+」 adds here (owner 11-10: no button of its own beside it).
  $('new-doc').onclick = () => toggleMenu($('new-doc'), folderAddItems())
  $('empty-upload').onclick = () => (inWorkspace() ? pickUpload() : uploadFiles())
  // The computer's files dropped on the list: into the folder on screen (a folder's row takes them itself, dropOnto).
  const listPane = $('file-list').parentElement
  listPane.addEventListener('dragover', (event) => {
    if (droppingFiles(event)) event.preventDefault()
  })
  listPane.addEventListener('drop', (event) => {
    if (!droppingFiles(event)) return
    event.preventDefault()
    void uploadDropped(event.dataTransfer, state.folder ?? '')
  })
  $('move-cancel').onclick = closeMoveDialog
  $('move-dialog').addEventListener('pointerdown', (event) => {
    if (event.target === $('move-dialog')) closeMoveDialog()
  })
  $('conflicts-done').onclick = () => ($('conflicts').hidden = true)
  $('rules-cancel').onclick = closeRulesDialog
  $('rules-save').onclick = () => void saveRules()
  $('rules-dialog').addEventListener('pointerdown', (event) => {
    if (event.target === $('rules-dialog')) closeRulesDialog()
  })
  $('rules-dialog').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeRulesDialog()
  })
  $('phone-text-share').onclick = () => { if (state.shown && canForward()) void forwardEntries([state.shown]) }
  $('phone-text-download').onclick = () => { if (state.shown) void downloadEntry(state.shown) }
  $('doc-title').ondblclick = () => {
    if (state.shown && canRename(state.shown)) startRename($('doc-title'), state.shown)
  }
  $('more').onclick = () => {
    const entry = state.shown
    // 对照 (side by side) is the open text's third way to show itself: a checked item here, where the pane has room.
    const split = state.current?.file.type === 'text' && document.body.dataset.kind !== 'json' && !narrowPane?.matches
      ? [{ text: state.t.split, checked: state.mode === 'split', run: () => setMode(state.mode === 'split' ? 'preview' : 'split') }, { separator: true }] : []
    if (entry) showFileMenu($('more'), entry, (yes) => [...split, ...fileMenuItems($('doc-title'), entry, { canDelete: yes, head: true })], { file: touchPane?.matches && !inCopy(entry) ? entry : undefined })
  }
  document.addEventListener('pointerdown', (event) => {
    clearTimeout(openingName)
    // A press on the control of the open menu: its click closes the menu (the host's menu may already have closed itself).
    state.menuPressed = state.menuAnchor?.contains(event.target) ? state.menuAnchor : null
    if (state.menuAnchor && !state.menuAnchor.contains(event.target)) closeMenu()
  })
  document.addEventListener('keydown', (event) => {
    clearTimeout(openingName)
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key === 's' && state.current?.source) {
      event.preventDefault()
      void saveWhole(state.current)
    }
    if (event.key !== 'Escape') return
    if (!state.menuAnchor && state.details) closeDetails()
    else if (!state.menuAnchor && (state.picked.size || state.selecting)) clearPicks()
    closeMenu()
    if (!$('move-dialog').hidden) closeMoveDialog()
  })
  // The menu stays where its ⋯ was: a scroll (the list's too, captured) or a resize moves the ⋯ away from it.
  document.addEventListener('scroll', () => closeMenu(), true)
  window.addEventListener('resize', () => closeMenu())
  narrowPane?.addEventListener?.('change', applyMode)
  for (const mode of ['split', 'preview']) $(`mode-${mode}`).onclick = () => setMode(mode)
  $('mode-edit').onclick = () => (state.current && copiesToChange(state.current.entry) ? void writableCopyOf(state.current.entry) : setMode('edit'))
  $('json-apply').onclick = () => state.current?.jsonApply?.()
  $('json-discard').onclick = () => state.current?.jsonDiscard?.()
  $('preview').addEventListener('contextmenu', (event) => contentMenu(event, true))
  $('editor').addEventListener('contextmenu', (event) => contentMenu(event, false))
  blockControls.addEventListener('pointerenter', cancelBlockHandleHide)
  blockControls.addEventListener('pointerleave', scheduleBlockHandleHide)
  blockControls.addEventListener('focusout', scheduleBlockHandleHideUnlessHovered)
  blockHandle.onclick = (event) => void openBlockMenu(event)
  $('preview').addEventListener('change', tickTask)
  $('empty-write').onclick = () => {
    setMode(state.mode === 'split' && !narrowPane?.matches ? 'split' : 'edit')
    state.current?.view?.focus()
  }
  $('empty-draft').onclick = () => {
    const current = state.current
    if (current) gugu.dispatch(state.t.emptyAsk, { draft: true, refs: [{ file: current.entry }] }).catch((error) => showBanner(failureText(error), 'error', false, error))
  }
  // A pill's place stays marked, and what was said of it, until the next press on the file.
  for (const id of ['editor', 'preview']) {
    $(id).addEventListener('pointerdown', () => {
      if (!state.found) return
      if (state.found.said) hideBanner()
      state.found = null
      applyMarks()
    })
  }
  gugu.onCommand?.((id) => {
    if (id === 'gugu.workspace.phone-folder-menu') showPhoneGroupFolderMenu()
    else void answerAboutTab(id)
  })
  gugu.onLink(goTo)
  setMode(state.mode)
  const contextFailed = (error) => showDocMessage(failureText(error))
  gugu.onContextChanged((ctx) => applyContext(ctx).catch(contextFailed))
  gugu.getContext().then(applyContext).catch(contextFailed)
  const bar = document.querySelector('.files-toolbar')
  new ResizeObserver(() => fitTools(bar, $('sort-label'))).observe(bar)
  let fitPathFrame = 0
  const fitPath = new ResizeObserver(() => {
    if (fitPathFrame) return
    // Fitting the breadcrumbs can resize the observed title itself. Don't write layout during observer delivery.
    fitPathFrame = requestAnimationFrame(() => {
      fitPathFrame = 0
      fitDocPath()
    })
  })
  fitPath.observe(document.querySelector('.doc-head'))
  fitPath.observe($('doc-title'))
}

start()
