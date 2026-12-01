// Root server/** (gugu-server CLIs, device link, ssh) reaches the session backend only through this file; the shim and the App background host have server-shim.ts and server-extension-background.ts.
export { assertCredentialWebsite } from '../../session/main/core/browser/credential-website'
export {
  AGENT_HOME_CALL,
  ATTACH_EXIT,
  ATTACH_PROTOCOL_VERSION,
  encodeDataFrame,
  encodeFrame,
  encodeJsonFrame,
  FRAME,
  FrameDecoder,
  HOST_RESUME_CALL,
  LINK_EXIT,
  LINK_PROTOCOL_MARK,
  LINK_PROTOCOL_MISMATCH_MARK,
  LINK_READY_MARK,
  OPEN_EXTERNAL_CALL,
  parseDataFrame,
  parseJson,
  ptyAttachSocketPath,
} from '../../session/main/core/pty/attach/attach-protocol'
export type { AttachError } from '../../session/main/core/pty/attach/attach-protocol'
export type { DirectTerminalResolver } from '../../session/main/core/pty/direct-terminal/controller'
export type { DirectTerminalAskpass, SshPromptOutcome } from '../../session/main/core/pty/direct-terminal/ssh-connect'
export { quoteShellArg } from '../../session/main/utils/shellEscape'
