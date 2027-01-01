import assert from 'node:assert/strict'
import BN from 'bn.js'
import {
  KNOWN_PLATFORM_COINS, PLATFORM_WALLET, mergePlatformCoins, totalClaimable,
} from '../src/lib/platform.ts'

assert.equal(PLATFORM_WALLET, 'HW276Eu766oxVswfKYHJzuqYD9HTHc4LE3KBU417ARxE')
assert.ok(KNOWN_PLATFORM_COINS.some(c => c.symbol === 'SOLJR' && c.route === 'pump'))
assert.ok(KNOWN_PLATFORM_COINS.some(c => c.symbol === 'BOT' && c.route === 'meteora'))
console.log('known platform coins ok')

const merged = mergePlatformCoins(KNOWN_PLATFORM_COINS, [
  { mint: KNOWN_PLATFORM_COINS[0].mint, name: 'Dupe', symbol: 'SOLJR', route: 'pump' },
  { mint: 'MintNew', name: 'New Coin', symbol: 'NEW', route: 'meteora' },
])
assert.equal(merged.length, KNOWN_PLATFORM_COINS.length + 1)
assert.equal(merged.filter(c => c.mint === KNOWN_PLATFORM_COINS[0].mint).length, 1)
assert.ok(merged.some(c => c.mint === 'MintNew'))
console.log('merge platform coins ok')

const rows = [
  { claimableLamports: new BN(3_668_598) },
  { claimableLamports: new BN(0) },
  { claimableLamports: new BN(1_000_000) },
]
assert.equal(totalClaimable(rows).toString(), '4668598')
assert.equal(totalClaimable([]).toString(), '0')
console.log('total claimable ok')
console.log('platform tests passed')
