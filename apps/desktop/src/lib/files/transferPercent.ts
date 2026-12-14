/** Whole percent for byte labels. Multiply first so 29/100 displays as 29%. */
export function transferPercent(done: number, total: number): number {
  return total > 0 ? Math.min(100, Math.floor((done * 100) / total)) : 0
}
