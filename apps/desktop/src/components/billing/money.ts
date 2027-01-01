export const yuan = (value: number) => `¥${Number.isInteger(value) ? value : value.toFixed(2)}`
