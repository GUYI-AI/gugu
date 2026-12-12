// cross-spawn 7.x has no exports field and no types for its escape module, which windows-launcher.ts imports.
declare module 'cross-spawn/lib/util/escape.js' {
  const escape: { batchCommand(command: string): string; batchArgument(argument: string): string };
  export default escape;
}
