export const standardEffortLabels = {
  low: { name: '低', description: '快速回应，推理较浅' },
  medium: { name: '中', description: '兼顾速度与推理深度，适合日常任务' },
  high: { name: '高', description: '更深的推理，适合复杂问题' },
  xhigh: { name: '极高', description: '超高推理深度，适合疑难问题' },
} as const;
