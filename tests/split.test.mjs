import assert from 'node:assert/strict'
import { redistributeSplit } from '../src/lib/split.ts'

const total = split => Object.values(split).reduce((a, b) => a + b, 0)
let split = { creator: 40, buybackBurn: 25, holderRewards: 15, treasury: 10, team: 10 }

split = redistributeSplit(split, 'holderRewards', 0)
assert.equal(split.holderRewards, 0)
assert.equal(total(split), 100)
console.log('holder rewards 0:', split)

split = redistributeSplit(split, 'treasury', 0)
assert.equal(split.treasury, 0)
assert.equal(split.holderRewards, 0)
assert.equal(total(split), 100)
console.log('treasury 0:', split)

split = redistributeSplit(split, 'creator', 100)
assert.deepEqual(split, { creator: 100, buybackBurn: 0, holderRewards: 0, treasury: 0, team: 0 })
console.log('creator 100:', split)

split = redistributeSplit(split, 'creator', 40)
assert.equal(split.creator, 40)
assert.equal(total(split), 100)
console.log('creator back to 40:', split)
console.log('split tests passed')
