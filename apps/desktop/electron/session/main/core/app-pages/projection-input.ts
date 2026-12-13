import { PROJECTION_NOT_SENT, PROJECTION_UNCONFIRMED, type ProjectionInputOutcome } from '@shared/extensions/projection-protocol';

export class ProjectionInputFailure extends Error {
  constructor(message: string, readonly uncertain: boolean, readonly outcome?: ProjectionInputOutcome) { super(message); }
}

export function failedProjectionInput(error: unknown, report?: () => void): ProjectionInputOutcome {
  if (error instanceof ProjectionInputFailure && error.outcome) return error.outcome;
  report?.();
  return error instanceof ProjectionInputFailure && error.uncertain
    ? { status: 'unknown', reason: PROJECTION_UNCONFIRMED } : { status: 'rejected', reason: PROJECTION_NOT_SENT };
}
