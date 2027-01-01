// One synchronous check for all producers. Editions needing permission close the gate at registration.
export let captureUntil = Infinity;
export let capturePeriod = 0;
export function activityCaptureAllowed(): boolean { return Date.now() < captureUntil; }
export function setCaptureDeadline(deadline: number): void {
  if (!activityCaptureAllowed() || !(Date.now() < deadline)) capturePeriod++;
  captureUntil = deadline;
}
