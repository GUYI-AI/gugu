/** Whole percent for byte labels only. Dividing first can turn 29/100 into 28%; scaling large numbers can round up a byte early. */
export function transferPercent(done: number, total: number): number {
  if (done >= 0 && total > 0 && Number.isSafeInteger(done) && Number.isSafeInteger(total)) {
    return Math.min(100, Number(BigInt(done) * 100n / BigInt(total)))
  }
  return Math.min(100, Math.floor((done / total) * 100))
}
