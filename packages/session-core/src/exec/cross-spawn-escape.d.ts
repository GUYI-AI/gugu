// cross-spawn ships no types for its escape module; declare the two functions windows-launcher.ts uses.
declare module 'cross-spawn/lib/util/escape.js' {
  const escape: {
    batchCommand(command: string): string;
    batchArgument(argument: string): string;
  };
  export default escape;
}
