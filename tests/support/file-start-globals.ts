// @@@file-start-reset — the last setup file: the first test file in a worker records the globals it starts with, after
// every setup file ran, and file-start-reset.ts gives each later file those. See there.
const start = (globalThis as { __guguWorkerStart?: { globals?: PropertyDescriptorMap } }).__guguWorkerStart!
start.globals ??= Object.getOwnPropertyDescriptors(globalThis)
