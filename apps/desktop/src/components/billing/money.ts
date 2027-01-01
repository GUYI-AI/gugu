export const yuan = (value: number) => `¥${Number.isInteger(value) ? value : value.toFixed(2)}`

export const tierName = (tier: string) => tier.slice(0, 1).toUpperCase() + tier.slice(1)
