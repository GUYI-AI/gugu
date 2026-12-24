import type { ReactNode } from 'react';
import { useMobileShell } from '@/hooks/useMobileShell';
import { ReadFailedLine as DesktopLine, type ReadFailedLineProps } from '@/session/renderer/lib/ui/read-failed-line';
import { PhoneReadFailedLine } from '@/session/renderer/lib/ui/read-failed-line-phone';

/** What only a phone still shows, while its own design of a failed read is being built. */
export function OnPhone({ children }: { children: ReactNode }) {
  return useMobileShell() ? children : null;
}

/**
 * For a page shown on both a computer and a phone. A computer: the one look (read-failed-line). A phone keeps what each
 * page had (`phone`, or the line it already used) until its own design lands.
 */
export function ReadFailedLine({ phone, ...line }: ReadFailedLineProps & { phone?: ReactNode }) {
  if (!useMobileShell()) return <DesktopLine {...line} />;
  return phone !== undefined ? phone : <PhoneReadFailedLine message={line.message} onRetry={line.onRetry} className={line.className} />;
}
