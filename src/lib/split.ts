import type { FeeSplit } from './types.ts'

const keys: Array<keyof FeeSplit> = ['creator', 'buybackBurn', 'holderRewards', 'treasury', 'team']

export function redistributeSplit(current: FeeSplit, changedKey: keyof FeeSplit, rawValue: number): FeeSplit {
  const value = Math.max(0, Math.min(100, Math.round(Number.isFinite(rawValue) ? rawValue : 0)))
  const others = keys.filter(key => key !== changedKey)
  const remaining = 100 - value
  const otherTotal = others.reduce((sum, key) => sum + Math.max(0, current[key]), 0)

  const exact = new Map<keyof FeeSplit, number>()
  if (remaining === 0) {
    for (const key of others) exact.set(key, 0)
  } else if (otherTotal === 0) {
    for (const key of others) exact.set(key, remaining / others.length)
  } else {
    for (const key of others) exact.set(key, remaining * Math.max(0, current[key]) / otherTotal)
  }

  const next = { ...current, [changedKey]: value } as FeeSplit
  let assigned = value
  const remainders: Array<{ key: keyof FeeSplit; remainder: number }> = []
  for (const key of others) {
    const amount = exact.get(key) || 0
    const floor = Math.floor(amount)
    next[key] = floor
    assigned += floor
    remainders.push({ key, remainder: amount - floor })
  }
  remainders.sort((a, b) => b.remainder - a.remainder)
  let leftover = 100 - assigned
  for (const item of remainders) {
    if (leftover <= 0) break
    next[item.key] += 1
    leftover -= 1
  }
  return next
}
