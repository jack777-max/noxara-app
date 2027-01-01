import assert from 'node:assert/strict'
import BN from 'bn.js'
import {
  humanizeClaimError, lamportsToSol, loadLaunchRecords, saveLaunchRecord, shareOf,
} from '../src/lib/claim.ts'

assert.equal(lamportsToSol(new BN(0)), '0')
assert.equal(lamportsToSol(new BN(1_500_000_000)), '1.5')
assert.equal(lamportsToSol(new BN(123_456_789)), '0.123456789')
assert.equal(lamportsToSol(new BN(2_000_000_001)), '2.000000001')
console.log('lamportsToSol ok')

assert.equal(shareOf(new BN(1_000_000), 4000).toString(), '400000')
assert.equal(shareOf(new BN(999), 3333).toString(), '332')
console.log('shareOf ok')

const store = new Map()
const storage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, value),
}
const first = { mint: 'MintA', route: 'meteora', name: 'Alpha', symbol: 'ALP', wallet: 'WalletA', deployedAt: 1 }
const second = { mint: 'MintB', route: 'pump', name: 'Beta', symbol: 'BET', wallet: 'WalletA', deployedAt: 2 }
saveLaunchRecord(storage, first)
saveLaunchRecord(storage, second)
let records = loadLaunchRecords(storage)
assert.deepEqual(records.map(r => r.mint), ['MintB', 'MintA'])
saveLaunchRecord(storage, { ...first, name: 'Alpha Two', deployedAt: 3 })
records = loadLaunchRecords(storage)
assert.deepEqual(records.map(r => r.mint), ['MintA', 'MintB'])
assert.equal(records[0].name, 'Alpha Two')
store.set('noxara-launches-v1', 'not json')
assert.deepEqual(loadLaunchRecords(storage), [])
assert.deepEqual(loadLaunchRecords(null), [])
console.log('launch records ok')

assert.match(humanizeClaimError(new Error('User rejected the request')), /rejected/)
assert.match(humanizeClaimError(new Error('insufficient lamports')), /enough SOL/)
console.log('humanizeClaimError ok')
console.log('claim tests passed')
