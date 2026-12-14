export type BrowserKernelKind = 'builtin' | 'standalone';
export type BrowserKernelAction = 'builtin' | 'cancel' | 'remove'
  | { type: 'use-installed'; version: string }
  | { type: 'download-and-switch'; pin: string };

/**
 * The Computer Use App ships the installer: `missing` (not installed), `disabled` (turned off) or `outdated` (a version
 * before 0.6.0, without the installer) cannot install the standalone engine; an installed one keeps working without the App.
 */
export type BrowserKernelProvider = 'ready' | 'missing' | 'disabled' | 'outdated' | 'unavailable';

export type BrowserKernelError = 'download' | 'verify' | 'failed';

/** Download state describes real bytes; an installed browser is reported only after archive verification. */
export type BrowserKernelStatus = {
  provider: BrowserKernelProvider;
  /** Whether this computer has a Chrome for Testing build; known once the provider is ready. */
  supported: boolean;
  selected: BrowserKernelKind;
  phase: 'idle' | 'downloading' | 'installing' | 'cancelling';
  asset: { version: string; downloadBytes: number; pin: string } | null;
  installation: { version: string; installedBytes: number } | null;
  receivedBytes: number;
  totalBytes: number;
  needsRepair?: boolean;
  /** Why the last install failed: the installer's archive check (`verify`), its download, or anything else. */
  error: BrowserKernelError | null;
};
